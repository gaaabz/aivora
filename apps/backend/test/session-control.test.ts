import type { AuditRecord, SessionBudget } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  type AgentSession,
  type AgentSessionOptions,
  startAgentSession,
} from "../src/agent-session.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { waitUntilGone } from "./lib/liveness.ts"
import { type PeerScript, scriptedPeer, waitFor } from "./lib/scripted-peer.ts"

/**
 * S4 e and S4 f / T7: the kill switch and §8's per-turn budget, over the same scripted peer.
 *
 * Both rules are about a session the harness must cut rather than watch: a runaway turn, and a
 * turn that costs more than it was allowed. Both end with the peer really gone, a record that
 * names why, and an outcome that says it — `killed` for the switch, `failed` with the budget's
 * reason for the limit — and neither is allowed to hang, crash or pass by timing out.
 */

const AGENT = "aivora.director.agency"
const ADAPTER = "acp-scripted"
const CAPABILITY = "aivora.tool.artifact.write"
const SESSION_ID = "acp-peer-session"

/** A budget wide enough that nothing trips it. */
const ROOMY: SessionBudget = { maxCostUsd: 10, maxTokens: 1_000_000 }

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

async function start(
  started: ReturnType<typeof scriptedPeer>,
  overrides: Partial<AgentSessionOptions> = {},
): Promise<AgentSession> {
  const opened = await startAgentSession({
    audit,
    transport: started.transport,
    agentId: AGENT,
    adapter: ADAPTER,
    grants: [CAPABILITY],
    budget: ROOMY,
    lifecycleTimeoutMs: 10_000,
    cancelTimeoutMs: 2_000,
    terminateGraceMs: 1_000,
    ...overrides,
  })
  if (!opened.ok) throw new Error(`the session did not start: ${opened.refusal.message}`)
  return opened.session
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

function recordsOf(log: AuditLog, event: AuditRecord["event"]): readonly AuditRecord[] {
  return log.records().filter((record) => record.event === event)
}

describe("the kill switch cuts a running session", () => {
  it("stops a runaway peer within its bound: cancel sent, no update accepted, peer gone, killed", async () => {
    const started = peer("runaway")
    const session = await start(started)

    const turn = session.prompt("Spend as much as you like")
    await waitFor("the peer streaming", () => updateKinds(session).length >= 5)
    expect(session.state).toBe("running")

    const startedKillingAt = Date.now()
    const end = await session.kill()
    const elapsedMs = Date.now() - startedKillingAt

    // The outcome says it was killed, and neither of the two outcomes it could be mistaken for.
    expect(end.outcome).toBe("killed")
    expect(end.outcome).not.toBe("failed")
    expect(end.outcome).not.toBe("completed")
    expect(end.reason).toBe("kill_switch")
    expect(session.state).toBe("ended")
    // §8's switch is bounded: the peer is signalled, and the session does not wait for it.
    expect(elapsedMs).toBeLessThan(5_000)
    expect(end.detail).toContain(String(started.pid))

    // The peer *received* `session/cancel` before it was terminated: its own line proves it.
    if (process.platform !== "win32") {
      await waitFor("the peer's record of the cancel", () =>
        started.stderr().includes(`acp-peer: session/cancel ${SESSION_ID}`),
      )
    }

    // The process is really gone, by the suite's own liveness rule, and nothing is recorded after.
    const afterKill = session.events().length
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)
    expect(session.events()).toHaveLength(afterKill)
    expect(await turn).toEqual({
      ok: false,
      refusal: { code: "kill_switch", message: expect.any(String) },
    })

    expect(recordsOf(audit, "session.end")).toEqual([
      expect.objectContaining({ event: "session.end", outcome: "killed" }),
    ])
    expect(audit.records().map((record) => record.event)).toEqual(["session.start", "session.end"])
  })

  it("refuses a second kill and a new turn once the session is over", async () => {
    const started = peer("runaway")
    const session = await start(started)
    const turn = session.prompt("Go")
    await waitFor("the peer streaming", () => updateKinds(session).length >= 2)

    const first = await session.kill()
    const second = await session.kill()

    expect(second).toEqual(first)
    expect(await turn).toEqual({
      ok: false,
      refusal: { code: "kill_switch", message: expect.any(String) },
    })
    expect(await session.close()).toEqual(first)
    const again = await session.prompt("One more turn")
    expect(again).toEqual({
      ok: false,
      refusal: { code: "session_ended", message: expect.any(String) },
    })
    // One end, one record: a switch that keeps pressing does not write history twice.
    expect(recordsOf(audit, "session.end")).toHaveLength(1)
  })
})

describe("§8's per-turn budget ends the session with a record and a reason", () => {
  it.each([
    {
      limit: "tokens",
      budget: { maxCostUsd: 10, maxTokens: 100_000 },
      observed: 250_000,
      maximum: 100_000,
    },
    {
      limit: "cost",
      budget: { maxCostUsd: 0.25, maxTokens: 10_000_000 },
      observed: 0.42,
      maximum: 0.25,
    },
  ])(
    "trips the $limit budget, records the refusal and leaves a legible end state",
    async ({ limit, budget, observed, maximum }) => {
      const started = peer("spend")
      const session = await start(started, { budget })

      const turn = await session.prompt("Write the launch copy")

      // Reported the way a refused call is: a refusal naming the limit the turn crossed.
      expect(turn).toEqual({
        ok: false,
        refusal: { code: "budget_exceeded", message: expect.stringContaining(String(observed)) },
      })

      const end = await session.whenEnded()
      expect(end.outcome).toBe("failed")
      expect(end.reason).toBe("budget_exceeded")
      expect(end.detail).toContain(String(observed))
      expect(end.detail).toContain(String(maximum))

      // §4 f: the trip is a record of its own, before the session's end, naming what was seen.
      expect(recordsOf(audit, "session.limit")).toEqual([
        expect.objectContaining({
          event: "session.limit",
          sessionId: SESSION_ID,
          limit,
          observed,
          maximum,
          reason: "budget_exceeded",
        }),
      ])
      expect(audit.records().map((record) => record.event)).toEqual([
        "session.start",
        "session.limit",
        "session.end",
      ])
      expect(await waitUntilGone(started.pid, 5_000)).toBe(true)
      // The turn itself did complete at the peer; the harness cut the session after it.
      expect(updateKinds(session).at(-1)).toBe("state_update")
    },
  )

  it("does not count the cached context a turn reads again against the token budget", async () => {
    const started = peer("cached")
    const session = await start(started, { budget: { maxCostUsd: 10, maxTokens: 200_000 } })

    const first = await session.prompt("Draft the plan")
    const second = await session.prompt("Refine the plan")

    expect(first).toEqual(expect.objectContaining({ ok: true }))
    expect(second).toEqual(expect.objectContaining({ ok: true }))
    expect(session.state).not.toBe("ended")
    expect(session.usage.tokens).toBe(6_000)
    expect(recordsOf(audit, "session.limit")).toEqual([])
  })

  it("still trips the token budget when a turn's uncached spend crosses it", async () => {
    const started = peer("cached")
    const session = await start(started, { budget: { maxCostUsd: 10, maxTokens: 2_500 } })

    const turn = await session.prompt("Draft the plan")

    expect(turn).toEqual({
      ok: false,
      refusal: {
        code: "budget_exceeded",
        message: "the turn spent 3000 tokens, over the declared maximum 2500",
      },
    })
    const end = await session.whenEnded()
    expect(end.outcome).toBe("failed")
    expect(end.reason).toBe("budget_exceeded")
    expect(recordsOf(audit, "session.limit")).toEqual([
      expect.objectContaining({
        event: "session.limit",
        limit: "tokens",
        observed: 3_000,
        maximum: 2_500,
        reason: "budget_exceeded",
      }),
    ])
    expect(await waitUntilGone(started.pid, 5_000)).toBe(true)
  })
})
