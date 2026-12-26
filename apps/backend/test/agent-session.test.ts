import type {
  AcpNotification,
  AuditRecord,
  CapabilityPermissions,
  ToolCallGrant,
} from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  type AgentSession,
  type AgentSessionOptions,
  startAgentSession,
} from "../src/agent-session.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { createCapabilityRegistry } from "../src/capability-registry.ts"
import { runToolCall } from "../src/permission-gate.ts"
import { waitUntilGone } from "./lib/liveness.ts"
import { type PeerScript, scriptedPeer, waitFor } from "./lib/scripted-peer.ts"

/**
 * S4 e / T6: the scripted ACP peer and the session lifecycle the harness drives. Every case talks
 * to a real child process and asserts what an operator could see — the session's outcome, the
 * event stream it recorded, the audit it wrote, and whether the peer process is gone. No case
 * asserts on a private helper, and none passes by timing out: a turn always settles on an event.
 */

/** The `sha256` of "test", so a registered manifest looks like a real one. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

const AGENT = "aivora.director.agency"
const ADAPTER = "acp-scripted"
const CAPABILITY = "aivora.tool.artifact.write"
const TOOL = "aivora.tool.artifact.write"
const SESSION_ID = "acp-peer-session"
const MARKER = "a-marker-that-must-never-reach-the-audit"

/** §1.1 tool manifest, holding exactly the permissions each case grants it. */
function manifest(permissions: CapabilityPermissions): Record<string, unknown> {
  const integrity = { sha256: DIGEST, publisher: "aivora.publisher.test" }
  return {
    id: CAPABILITY,
    version: "1.0.0",
    kind: "tool",
    runtime: "node",
    entrypoint: "tools/artifact-write.js",
    permissions,
    integrity,
    minHarnessVersion: "0.1.0",
    platforms: { "linux-x64": { artifact: "tools/artifact-write.js", integrity } },
    updates: { channel: "pinned", feedId: "aivora.feed.test" },
  }
}

/** A grant for the registered capability: the §1.2 permissions and the §3 tool ids. */
function grantOf(): ToolCallGrant {
  const registered = createCapabilityRegistry().register(manifest({ "fs.write": ["artifacts"] }))
  if (!registered.ok) throw new Error(registered.refusal.message)
  return { capability: registered.capability, tools: [TOOL] }
}

let audit: AuditLog
const peers: ReturnType<typeof scriptedPeer>[] = []

function peer(script: PeerScript): ReturnType<typeof scriptedPeer> {
  const started = scriptedPeer(script)
  peers.push(started)
  return started
}

beforeEach(() => {
  audit = createAuditLog()
})

afterEach(() => {
  for (const started of peers.splice(0)) started.stop()
})

function optionsOf(
  started: ReturnType<typeof scriptedPeer>,
  overrides: Partial<AgentSessionOptions> = {},
): AgentSessionOptions {
  return {
    audit,
    transport: started.transport,
    agentId: AGENT,
    adapter: ADAPTER,
    grants: [CAPABILITY],
    budget: { maxCostUsd: 10, maxTokens: 1_000_000 },
    lifecycleTimeoutMs: 10_000,
    cancelTimeoutMs: 2_000,
    terminateGraceMs: 1_000,
    ...overrides,
  }
}

async function start(
  started: ReturnType<typeof scriptedPeer>,
  overrides: Partial<AgentSessionOptions> = {},
): Promise<AgentSession> {
  const opened = await startAgentSession(optionsOf(started, overrides))
  if (!opened.ok) throw new Error(`the session did not start: ${opened.refusal.message}`)
  return opened.session
}

/** The `sessionUpdate` discriminants of the recorded stream, in order. */
function updateKinds(events: readonly AcpNotification[]): string[] {
  return events.flatMap((event) => {
    if (event.method !== "session/update") return []
    const params = event.params as { update?: { sessionUpdate?: unknown } } | undefined
    const kind = params?.update?.sessionUpdate
    return typeof kind === "string" ? [kind] : []
  })
}

/** The text of every recorded `agent_message_chunk`, in order. */
function chunks(events: readonly AcpNotification[]): string[] {
  return events.flatMap((event) => {
    if (event.method !== "session/update") return []
    const update = (event.params as { update?: Record<string, unknown> } | undefined)?.update
    if (update?.sessionUpdate !== "agent_message_chunk") return []
    const content = update.content as { type?: unknown; text?: unknown } | undefined
    return typeof content?.text === "string" ? [content.text] : []
  })
}

function recordsOf(log: AuditLog, event: AuditRecord["event"]): readonly AuditRecord[] {
  return log.records().filter((record) => record.event === event)
}

describe("the harness drives a scripted ACP peer through a whole session", () => {
  it("initializes, opens a session, runs a turn to completion and records what it saw", async () => {
    const started = peer("complete")
    const session = await start(started)

    // `session/new` is where the id comes from: the agent names the session, not the harness.
    expect(session.id).toBe(SESSION_ID)
    expect(session.agentId).toBe(AGENT)
    expect(session.adapter).toBe(ADAPTER)
    expect(session.state).toBe("ready")

    const turn = await session.prompt("Plan the launch")
    expect(turn).toEqual({ ok: true, stopReason: "end_turn", usage: { tokens: 120, costUsd: 0 } })
    expect(session.usage).toEqual({ tokens: 120, costUsd: 0 })

    // §2: the event stream is the peer's own, verbatim and in arrival order.
    expect(session.events()).toEqual([
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: SESSION_ID,
          update: { sessionUpdate: "state_update", state: "running" },
        },
      },
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: { type: "text", text: "The plan is" },
          },
        },
      },
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: { type: "text", text: " ready." },
          },
        },
      },
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: SESSION_ID,
          update: {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "end_turn",
            usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 },
          },
        },
      },
    ])

    // One tool call through the gate lands in the same log, between the session's own records.
    const outcome = await runToolCall({
      audit,
      grant: grantOf(),
      call: {
        tool: TOOL,
        arguments: { path: "artifacts/launch/note.md", marker: MARKER },
        targets: [{ permission: "fs.write", path: "artifacts/launch/note.md" }],
      },
      dispatch: () => ({ written: true }),
    })
    expect(outcome.ok).toBe(true)

    const end = await session.close()
    expect(end.outcome).toBe("completed")
    expect(end.reason).toBe("turn_completed")
    expect(end.detail).toContain(SESSION_ID)
    expect(session.state).toBe("ended")
    expect(session.end()).toEqual(end)
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)

    const records = audit.records()
    expect(records.map((record) => record.event)).toEqual([
      "session.start",
      "tool.call",
      "session.end",
    ])
    // §7's `session.start` fields, whole and closed: the shared record table still answers these.
    const startRecord = records[0]
    expect(startRecord).toMatchObject({
      agentId: AGENT,
      adapter: ADAPTER,
      sessionId: SESSION_ID,
      grants: [CAPABILITY],
    })
    expect(Object.keys(startRecord ?? {}).sort()).toEqual([
      "adapter",
      "agentId",
      "event",
      "grants",
      "seq",
      "sessionId",
      "timestamp",
    ])
    expect(records[2]).toMatchObject({
      agentId: AGENT,
      adapter: ADAPTER,
      sessionId: SESSION_ID,
      grants: [CAPABILITY],
      outcome: "completed",
    })
    // §7: the digest is recorded, the arguments never are.
    expect(records[1]).toMatchObject({ capabilityId: CAPABILITY, tool: TOOL, result: "allowed" })
    expect(JSON.stringify(records)).not.toContain(MARKER)
  })

  it("hands out an event stream nothing can rewrite", async () => {
    const started = peer("complete")
    const session = await start(started)
    await session.prompt("Plan the launch")

    const handed = session.events() as AcpNotification[]
    expect(() => {
      handed.length = 0
    }).toThrow(TypeError)
    expect(session.events()).toHaveLength(4)
  })

  it("cancels a turn mid-stream and ends with the cancelled outcome, not a completed one", async () => {
    const started = peer("cancel")
    const session = await start(started)

    const turn = session.prompt("Write the launch copy")
    await waitFor("the peer streaming", () => chunks(session.events()).length >= 3)
    expect(session.state).toBe("running")

    const end = await session.cancel()

    expect(end.outcome).toBe("cancelled")
    expect(end.reason).toBe("client_cancel")
    expect(await turn).toEqual({
      ok: false,
      refusal: { code: "client_cancel", message: expect.any(String) },
    })
    expect(session.state).toBe("ended")
    // The cancel is a wire message (`session/cancel`), and the peer's own record proves it arrived.
    await waitFor("the peer's record of the cancel", () =>
      started.stderr().includes(`acp-peer: session/cancel ${SESSION_ID}`),
    )
    // The turn ended where the cancel arrived: the peer reported it cancelled, and nothing after
    // the end is recorded.
    const recorded = updateKinds(session.events())
    expect(recorded.at(-1)).toBe("state_update")
    const last = session.events().at(-1)
    expect((last?.params as { update?: unknown } | undefined)?.update).toMatchObject({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "cancelled",
    })
    const stoppedAt = session.events().length
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)
    expect(session.events()).toHaveLength(stoppedAt)

    expect(recordsOf(audit, "session.end")).toEqual([
      expect.objectContaining({ event: "session.end", outcome: "cancelled" }),
    ])
  })

  it("ends failed, and settles the turn, when the peer dies mid-turn", async () => {
    const started = peer("die")
    const session = await start(started)

    const turn = await session.prompt("Delegate the research")

    expect(turn.ok).toBe(false)
    expect(turn).toEqual({
      ok: false,
      refusal: { code: "peer_closed", message: expect.any(String) },
    })

    const end = await session.whenEnded()
    expect(end.outcome).toBe("failed")
    expect(end.reason).toBe("peer_closed")
    expect(end.detail).toMatch(/code 1/)
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)

    expect(recordsOf(audit, "session.end")).toEqual([
      expect.objectContaining({ event: "session.end", outcome: "failed" }),
    ])
  })

  it("refuses to start, and leaves no process behind, when the peer never answers initialize", async () => {
    const started = peer("mute")

    const opened = await startAgentSession(optionsOf(started))

    expect(opened.ok).toBe(false)
    if (opened.ok) return
    expect(opened.refusal.code).toBe("peer_closed")
    expect(opened.refusal.message.length).toBeGreaterThan(0)
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)
    // A session that never started is not in the audit either.
    expect(audit.records()).toEqual([])
  })
})

describe("a turn an ACP v1 peer reports in the response to session/prompt", () => {
  it("settles the turn and accounts the response's own usage in §8's budget", async () => {
    const started = peer("v1")
    const session = await start(started)

    const turn = await session.prompt("Plan the launch")

    // The stop reason and what the turn spent travel in the response; §8's budget measures the turn
    // the same way it measures a v2 one.
    expect(turn).toEqual({ ok: true, stopReason: "end_turn", usage: { tokens: 120, costUsd: 0 } })
    expect(session.usage).toEqual({ tokens: 120, costUsd: 0 })
    // The turn ended and the session is still open: a response is not a session end.
    expect(session.state).toBe("ready")
    expect(session.end()).toBeUndefined()
    expect(chunks(session.events())).toEqual(["The plan is ready."])
  })

  it("normalizes the dialect at the session layer: the stream ends with the idle transition the peer omitted", async () => {
    const started = peer("v1")
    const session = await start(started)
    // A follower, not only the replay: the terminal frame has to reach a consumer as it happens.
    const delivered: AcpNotification[] = []
    const stop = session.follow((event) => delivered.push(event))

    await session.prompt("Plan the launch")
    stop()

    // The sequence a consumer reads is the one a v2 peer sends — chunks, then the terminal idle.
    expect(updateKinds(session.events())).toEqual(["agent_message_chunk", "state_update"])
    const terminal = session.events().at(-1) as AcpNotification
    expect(terminal).toEqual({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "state_update",
          state: "idle",
          stopReason: "end_turn",
          usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 },
        },
      },
      // Honest about its author: this frame is the session layer's, never the agent's.
      synthesized: { by: "session-layer", reason: expect.any(String) },
    })
    expect(delivered.map((event) => JSON.stringify(event))).toEqual(
      session.events().map((event) => JSON.stringify(event)),
    )
  })

  it("invents no terminal frame when the peer already reported the turn's end on the stream", async () => {
    const session = await start(peer("complete"))

    await session.prompt("Plan the launch")

    // One dialect, two peers: the only terminal frame here is the peer's own, unmarked.
    expect(updateKinds(session.events()).filter((kind) => kind === "state_update")).toHaveLength(2)
    const terminal = session.events().at(-1) as AcpNotification
    expect(terminal.synthesized).toBeUndefined()
    expect((terminal.params as { update?: unknown }).update).toMatchObject({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
    })
  })

  it("ends failed instead of enforcing a budget over a usage it cannot measure", async () => {
    const started = peer("v1-unreadable")
    const session = await start(started)

    const turn = await session.prompt("Plan the launch")

    expect(turn).toMatchObject({ ok: false, refusal: { code: "protocol_error" } })
    const end = await session.whenEnded()
    expect(end).toMatchObject({ outcome: "failed", reason: "protocol_error" })
    expect(end.detail).toContain("usage")
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)
  })
})

describe("a turn that carries attachments", () => {
  it("sends the D3 blocks after the text block, and the text block alone without attachments", async () => {
    const started = peer("echo")
    const session = await start(started)

    const turn = await session.prompt("see", [
      { name: "a b.png", mimeType: "image/png", data: "AAEC" },
      { name: "n.txt", mimeType: "text/plain", data: Buffer.from("hola").toString("base64") },
      { name: "p.pdf", mimeType: "application/pdf", data: "JVBERg==" },
    ])
    expect(turn.ok).toBe(true)
    const [text, forwarded] = chunks(session.events())
    expect(text).toBe("see")
    expect(JSON.parse(forwarded ?? "null")).toEqual([
      { type: "image", mimeType: "image/png", data: "AAEC" },
      {
        type: "resource",
        resource: { uri: "attachment:///n.txt", mimeType: "text/plain", text: "hola" },
      },
      {
        type: "resource",
        resource: { uri: "attachment:///p.pdf", mimeType: "application/pdf", blob: "JVBERg==" },
      },
    ])

    await session.prompt("plain", [])
    expect(chunks(session.events()).slice(2)).toEqual(["plain"])
  })
})
