import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import type { AcpNotification, SessionBudget } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  type AgentCommandSessionStart,
  STDIO_ADAPTER,
  startAgentSessionFromCommand,
} from "../src/agent-adapter.ts"
import type { AgentSession, AgentSessionOptions } from "../src/agent-session.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { AGENT_ARGS_ENV, AGENT_COMMAND_ENV } from "../src/env.ts"
import { type BackendServer, startServer } from "../src/server.ts"
import { SESSION_EVENTS_PATH } from "../src/session-stream.ts"
import { waitUntilGone } from "./lib/liveness.ts"
import { type PeerScript, waitFor } from "./lib/scripted-peer.ts"
import { openSessionClient, type SessionClient } from "./lib/session-client.ts"

/**
 * M4's adapter: the ACP child the backend spawns from `AIVORA_AGENT_COMMAND`, driven end to end.
 *
 * Every case below is the production path with one substitution — the command names this repo's
 * scripted peer instead of a real CLI — so nothing here exercises a fake the product does not run.
 * The adapter never learns which one it spawned: it starts a process, wraps its stdio in the same
 * transport and hands it to the same session layer, and the assertions are what an operator could
 * read: the bytes on the SSE wire, the audit records, the session's public surface, and the peer's
 * own liveness afterwards.
 */

const PEER_FIXTURE = fileURLToPath(new URL("./fixtures/acp-peer.mjs", import.meta.url))
const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const SESSION_ID = "acp-peer-session"

const TOKEN = "adapter-test-token-4b7d2e90"
const ORIGIN = "http://127.0.0.1:5173"
const AGENT = "aivora.director.agency"
const CAPABILITY = "aivora.tool.artifact.write"

const ROOMY: SessionBudget = { maxCostUsd: 10, maxTokens: 1_000_000 }

/** The scripted peer as a *command*: exactly what the environment would name for a real CLI. */
function command(script: PeerScript) {
  return { command: process.execPath, args: [PEER_FIXTURE, script] }
}

let audit: AuditLog
let server: BackendServer | undefined
const children: ChildProcess[] = []

beforeEach(() => {
  audit = createAuditLog()
})

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
  const running = server
  server = undefined
  await running?.close()
})

interface Started {
  readonly session: AgentSession
  readonly pid: number | undefined
  readonly stderr: () => string
}

async function start(
  script: PeerScript,
  overrides: Partial<AgentSessionOptions> = {},
): Promise<Started> {
  const opened: AgentCommandSessionStart = await startAgentSessionFromCommand({
    command: command(script),
    audit,
    agentId: AGENT,
    adapter: STDIO_ADAPTER,
    grants: [CAPABILITY],
    budget: ROOMY,
    lifecycleTimeoutMs: 10_000,
    cancelTimeoutMs: 2_000,
    terminateGraceMs: 1_000,
    ...overrides,
  })
  if (!opened.ok) throw new Error(`the session did not start: ${opened.refusal.message}`)
  return { session: opened.session, pid: opened.pid, stderr: opened.stderr }
}

async function launch(session?: AgentSession): Promise<BackendServer> {
  const started = await startServer({
    token: TOKEN,
    allowedOrigins: [ORIGIN],
    ...(session === undefined ? {} : { session }),
  })
  server = started
  return started
}

const AUTHENTICATED = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }

interface RunningEntry {
  readonly child: ChildProcess
  readonly port: number
  /** Resolves with the exit code once the process is gone. */
  readonly exited: Promise<number | null>
}

/** Starts the real entry point with a launch's own environment and waits for its listening line. */
async function spawnEntry(env: NodeJS.ProcessEnv): Promise<RunningEntry> {
  const child = spawn(process.execPath, [BACKEND_ENTRY], {
    env,
    stdio: ["ignore", "pipe", "pipe", "ignore"],
  })
  children.push(child)

  let stdout = ""
  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk
  })
  let stderr = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk
  })

  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code))
  })

  const deadline = Date.now() + 15_000
  let port: number | undefined
  while (Date.now() < deadline && port === undefined) {
    const match = /listening on 127\.0\.0\.1:(\d+)/.exec(stdout)
    if (match !== null) port = Number(match[1])
    else await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (port === undefined) throw new Error(`never saw the listening line: ${stdout}${stderr}`)
  return { child, port, exited }
}

/** The recorded `sessionUpdate` discriminants, in order. */
function updateKinds(session: AgentSession): string[] {
  return session.events().flatMap((event) => {
    if (event.method !== "session/update") return []
    const params = event.params as { update?: { sessionUpdate?: unknown } } | undefined
    const kind = params?.update?.sessionUpdate
    return typeof kind === "string" ? [kind] : []
  })
}

function endFrameOf(client: SessionClient): Record<string, unknown> {
  const ending = client.frames.find((frame) => frame.event === "session.end")
  return JSON.parse(ending?.data ?? "{}") as Record<string, unknown>
}

function eventFramesOf(client: SessionClient): AcpNotification[] {
  return client.frames
    .filter((frame) => frame.event === "session.event")
    .map((frame) => JSON.parse(frame.data) as AcpNotification)
}

describe("a configured command's session is the session the HTTP surface already serves", () => {
  it("runs one turn to completion, streaming every update in order over SSE", async () => {
    const { session, pid } = await start("complete")
    const { port } = await launch(session)

    // Connected before the turn: the route follows the session, it does not read it afterwards.
    const client = await openSessionClient(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    expect(client.status).toBe(200)
    expect(client.headers["content-type"]).toBe("text/event-stream; charset=utf-8")

    const turn = await session.prompt("Write the launch copy")
    expect(turn.ok).toBe(true)
    const end = await session.close()
    await client.ended

    // The child's stream reached the session verbatim, in the order its own script emits it.
    expect(updateKinds(session)).toEqual([
      "state_update",
      "agent_message_chunk",
      "agent_message_chunk",
      "state_update",
    ])
    expect(eventFramesOf(client)).toEqual([...session.events()])
    expect(client.frames.at(-1)?.event).toBe("session.end")
    expect(endFrameOf(client)).toMatchObject({ sessionId: SESSION_ID, outcome: "completed" })
    expect(end.reason).toBe("turn_completed")

    // §7's records are written by the same session layer, unchanged by the adapter.
    expect(audit.records().map((record) => record.event)).toEqual(["session.start", "session.end"])
    expect(audit.records()[0]).toMatchObject({ agentId: AGENT, adapter: STDIO_ADAPTER })
    expect(await waitUntilGone(pid ?? 0, 5_000)).toBe(true)
  })

  it("cancels a running turn: the child receives session/cancel and the session ends cancelled", async () => {
    const { session, pid, stderr } = await start("cancel")
    const { port } = await launch(session)
    const client = await openSessionClient(port, SESSION_EVENTS_PATH, AUTHENTICATED)

    const turn = session.prompt("Draft the campaign")
    await waitFor("the child streaming", () => session.events().length >= 4)

    const end = await session.cancel()
    await client.ended

    expect(end).toMatchObject({ outcome: "cancelled", reason: "client_cancel" })
    expect(endFrameOf(client)).toMatchObject({ outcome: "cancelled", reason: "client_cancel" })
    expect(await turn).toMatchObject({ ok: false })

    // The child's own line proves it *received* the notification, not merely that we sent one.
    await waitFor("the child's record of the cancel", () =>
      stderr().includes(`acp-peer: session/cancel ${SESSION_ID}`),
    )
    expect(await waitUntilGone(pid ?? 0, 5_000)).toBe(true)
  })

  it("reports a child that dies mid-turn as failed, and never hangs the turn or the stream", async () => {
    const { session, pid } = await start("die")
    const { port } = await launch(session)
    const client = await openSessionClient(port, SESSION_EVENTS_PATH, AUTHENTICATED)

    const turn = await session.prompt("Write the launch copy")
    expect(turn).toEqual({
      ok: false,
      refusal: { code: "peer_closed", message: expect.any(String) },
    })

    await client.ended
    const end = await session.whenEnded()
    expect(end.outcome).toBe("failed")
    expect(end.reason).toBe("peer_closed")
    expect(end.detail).toContain(String(pid))
    expect(endFrameOf(client)).toMatchObject({
      sessionId: SESSION_ID,
      outcome: "failed",
      reason: "peer_closed",
    })
    // The chunk it did emit before dying is still there: the stream is not rewritten by the end.
    expect(updateKinds(session)).toContain("agent_message_chunk")
    expect(await waitUntilGone(pid ?? 0, 5_000)).toBe(true)
  })

  it("lets the kill switch end the child, with the session's own outcome and record", async () => {
    const { session, pid } = await start("runaway")
    const { port } = await launch(session)
    const client = await openSessionClient(port, SESSION_EVENTS_PATH, AUTHENTICATED)

    const turn = session.prompt("Go on forever")
    await waitFor("the child streaming", () => session.events().length >= 4)

    const end = await session.kill()
    await client.ended

    expect(end).toMatchObject({ outcome: "killed", reason: "kill_switch" })
    expect(endFrameOf(client)).toMatchObject({ outcome: "killed", reason: "kill_switch" })
    expect(await turn).toMatchObject({ ok: false })
    // The child ignores cancel and SIGTERM: only a bounded SIGKILL leaves nothing running.
    expect(await waitUntilGone(pid ?? 0, 5_000)).toBe(true)
    expect(audit.records().map((record) => record.event)).toEqual(["session.start", "session.end"])
    expect(audit.records()[1]).toMatchObject({ outcome: "killed" })
  })

  it("refuses a command that cannot be started, naming the field instead of crashing", async () => {
    const opened = await startAgentSessionFromCommand({
      command: { command: "/nonexistent/aivora-agent-cli", args: ["--acp"] },
      audit,
      agentId: AGENT,
      adapter: STDIO_ADAPTER,
      grants: [CAPABILITY],
      budget: ROOMY,
    })

    expect(opened.ok).toBe(false)
    if (opened.ok) return
    expect(opened.refusal.code).toBe("peer_closed")
    expect(opened.refusal.message).toContain(AGENT_COMMAND_ENV)
    // No process ran, so there are no words of its own to report.
    expect(opened.stderr()).toBe("")
    // Nothing ran, so nothing was recorded: a launch that cannot reach its agent writes no history.
    expect(audit.records()).toEqual([])
  })

  it("keeps the peer's own stderr on a refusal, so a CLI that will not start can say why", async () => {
    // A stand-in for the shape a real CLI failure has: it starts, it refuses to speak ACP, and the
    // only account of the refusal is on its own stderr.
    const opened = await startAgentSessionFromCommand({
      command: {
        command: process.execPath,
        args: [
          "-e",
          "console.error('aivora-agent: not authenticated'); setTimeout(() => {}, 30_000)",
        ],
      },
      audit,
      agentId: AGENT,
      adapter: STDIO_ADAPTER,
      grants: [CAPABILITY],
      budget: ROOMY,
      lifecycleTimeoutMs: 3_000,
    })

    expect(opened.ok).toBe(false)
    if (opened.ok) return
    expect(opened.refusal.code).toBe("peer_timeout")
    await waitFor("the peer's own words", () =>
      opened.stderr().includes("aivora-agent: not authenticated"),
    )
    // The refusal still carries no history: a session that never started is not in the audit.
    expect(audit.records()).toEqual([])
  })
})

describe("the entry point serves the session orchestrator", () => {
  it("answers /healthz, opens the provider event stream and refuses an interrupt with nothing to stop", async () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AIVORA_BACKEND_TOKEN: TOKEN,
      AIVORA_ALLOWED_ORIGINS: `["${ORIGIN}"]`,
    }
    delete env[AGENT_COMMAND_ENV]
    delete env[AGENT_ARGS_ENV]
    delete env.AIVORA_DATA_DIR
    const { child, port, exited } = await spawnEntry(env)

    const health = await fetch(`http://127.0.0.1:${port}/healthz`, {
      headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN },
    })
    expect(health.status).toBe(200)
    expect(await health.text()).toBe("pong")

    const stream = await openSessionClient(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    expect(stream.status).toBe(200)
    expect(stream.headers["content-type"]).toBe("text/event-stream; charset=utf-8")

    const interrupt = await fetch(`http://127.0.0.1:${port}/session/interrupt`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: "{}",
    })
    expect(interrupt.status).toBe(409)
    expect(await interrupt.json()).toEqual({
      ok: false,
      refusal: { code: "nothing_to_stop", message: expect.any(String) },
    })

    child.kill("SIGTERM")
    expect(await exited).toBe(process.platform === "win32" ? null : 0)
  })
})
