import type {
  AcpNotification,
  AcpTokenUsage,
  PromptAttachment,
  SessionBudget,
  SessionEnd,
  SessionEndReason,
  SessionLimitName,
  SessionOutcome,
  SessionRefusal,
  SessionRefusalCode,
  SessionState,
  SessionUsage,
  TurnResult,
} from "@aivora/contracts"
import type { AcpTransport } from "./acp-transport.ts"
import { AcpPeerClosedError, AcpRpcError, AcpTimeoutError } from "./acp-transport.ts"
import type { AuditLog } from "./audit-log.ts"
import { documentParts } from "./providers/attachments.ts"

/**
 * The ACP session the harness drives (contract §2), its kill switch and §8's per-turn budget
 * (S4 e, S4 f / T6, T7).
 *
 * §2 lists the lifecycle the harness implements — initialize, session/new, prompt, the update
 * stream, cancel, close — and makes two promises about it: the event stream is persisted
 * **verbatim**, and the harness does not interpret agent output to decide what it means. This file
 * keeps both. A notification is stored as the envelope that arrived, in arrival order, and the only
 * things read out of the stream are the two facts the contract itself names: the idle transition
 * that ends a turn, and the `usage`/`cost` it reports, which §8's budget measures.
 *
 * ## The state machine
 *
 *     starting ──► ready ⇄ running
 *                    │        │
 *                    └────────┴──► ended
 *
 * `starting` is internal: `startAgentSession` hands out a session only once initialize and
 * session/new have answered. One turn at a time (`running`), and every way out of a session goes
 * through one `finish`, so a session has exactly one end, one outcome, one `session.end` record and
 * one closed peer. Nothing is accepted after the end: the stream cannot grow and no turn starts.
 *
 * ## The four outcomes
 *
 * §7's `SessionOutcome` is complete here, and each value has one path to it:
 *
 *  - `completed` — the turn ended on its own (`end_turn`, or an idle transition that named no stop
 *    reason) and the session was closed;
 *  - `cancelled` — the client sent `session/cancel`, or the agent reported its own turn cancelled;
 *  - `killed` — §8's kill switch (S4 e): the peer gets `session/cancel`, is terminated with a bound,
 *    and the outcome says `killed` — never `failed`, never `completed`;
 *  - `failed` — the peer exited or errored, the turn stopped for a reason that is not a completion,
 *    a message could not be read, or §8's budget was crossed (S4 f), with the reason naming which.
 *
 * ## One stream, whichever dialect reports the end
 *
 * ACP's two dialects disagree about where a turn's end lives. v2 acknowledges `session/prompt` and
 * reports the end as an idle `state_update` on the stream; v1 reports it — stop reason and usage —
 * in the response, and sends no idle transition at all. A consumer cannot be asked to know which
 * peer it is reading, and the reducer is not the place to teach it: it closes an open message on
 * the idle transition and nothing else.
 *
 * So the stream is normalized **here**, at the session layer: when a turn's end arrives only in the
 * response, the session writes the idle transition it implies into the stream, carrying that stop
 * reason and that usage, and marks it `synthesized: { by: "session-layer", … }` so it is never
 * mistaken for a frame the agent sent. Every consumer — the event route, the window's reducer, a
 * test — reads one sequence for the same turn, and no dialect reaches it.
 *
 * ## Why every end terminates the peer
 *
 * A session that has ended has no agent: leaving one running would hold the model, the tokens and
 * the process for a conversation nobody will read. `close` is the graceful form (the peer's input
 * ends and it exits), `cancel` and `kill` signal it, and all three are bounded, so a peer that
 * ignores signals cannot make an end hang.
 */

/** The defaults a caller does not have to name. All three are bounds, never pacing. */
const LIFECYCLE_TIMEOUT_MS = 10_000
const CANCEL_TIMEOUT_MS = 2_000
const TERMINATE_GRACE_MS = 1_000

/**
 * Why a terminal frame had to be written by this layer: the one dialect fact a consumer must not
 * have to know. ACP v1 reports a turn's end in the `session/prompt` response and sends no idle
 * transition for it — the frame `recordTurnEnd` writes below is marked with this sentence so the
 * stream stays one shape for every peer without any frame passing for the agent's own.
 */
const SYNTHESIZED_TURN_END_REASON =
  "the agent reported the turn's end in its session/prompt response, not as an idle transition on the stream"

export interface AgentSessionOptions {
  /** The append-only audit the session's records land in (§7). */
  readonly audit: AuditLog
  /** The peer, already speaking ACP. The session owns ending it, never starting it. */
  readonly transport: AcpTransport
  /** §7 `session.start`'s agent id, e.g. `aivora.director.agency`. */
  readonly agentId: string
  /** §7 `session.start`'s adapter, e.g. `acp-scripted`: which driver reached the agent. */
  readonly adapter: string
  /** §3: the capability ids this session is granted, recorded as §7's `grants`. */
  readonly grants: readonly string[]
  /** §8: declared before the session starts (S2 g) and enforced per turn. */
  readonly budget: SessionBudget
  /** The workspace root handed to `session/new` (§3: nothing above the granted roots). */
  readonly cwd?: string
  /** How long initialize and session/new may go unanswered. */
  readonly lifecycleTimeoutMs?: number
  /** How long `session/cancel` may take to settle the turn before the session ends anyway. */
  readonly cancelTimeoutMs?: number
  /** How long the peer may take to exit on a signal (or on stdin closing) before SIGKILL. */
  readonly terminateGraceMs?: number
}

/** A session that started, or the refusal that says why it did not. */
export type SessionStart =
  | { readonly ok: true; readonly session: AgentSession }
  | { readonly ok: false; readonly refusal: SessionRefusal }

/**
 * One live agent session. Every part of it is observable: the state, what it spent, the stream it
 * recorded, and how it ended. Nothing here decides whether a *tool* call is permitted — that gate
 * is `permission-gate.ts`, on the same audit log (S4 c).
 */
export interface AgentSession {
  /** The session id the agent named in `session/new`. */
  readonly id: string
  readonly agentId: string
  readonly adapter: string
  /** `ready` or `running` while live, `ended` once there is an outcome. Never `starting`. */
  readonly state: SessionState
  readonly budget: SessionBudget
  /** What the peer's own reports say this session has spent so far (§8). */
  readonly usage: SessionUsage
  /** Every notification the peer sent, verbatim and in arrival order. Frozen (§2). */
  events(): readonly AcpNotification[]
  /**
   * The same stream as it happens: what is already recorded, in order, then each new event. Returns
   * the unsubscribe. The replay is synchronous with this call, so a follower cannot miss an event
   * between subscribing and reading (M4's event stream is served from exactly this).
   */
  follow(listener: (event: AcpNotification) => void): () => void
  /** Runs one turn. Answers how it ended; never resolves while the turn is still running. */
  prompt(text: string, attachments?: readonly PromptAttachment[]): Promise<TurnResult>
  /** Sends `session/cancel`, lets the turn settle, then ends `cancelled`. */
  cancel(): Promise<SessionEnd>
  /** §8's one switch for this session: ends `killed`, with the peer terminated. */
  kill(): Promise<SessionEnd>
  /** Ends `completed`, or cancels a turn that is still running. */
  close(): Promise<SessionEnd>
  /** The end once it happened, `undefined` while the session is live. */
  end(): SessionEnd | undefined
  /** Resolves with the end, whenever and however it happens. */
  whenEnded(): Promise<SessionEnd>
}

function documentBlocks(attachment: PromptAttachment): readonly Record<string, unknown>[] {
  const { data, document } = attachment
  if (document === undefined || data !== "") return [attachmentBlock(attachment)]
  return documentParts(attachment, document).map((part) =>
    typeof part === "string"
      ? { type: "text", text: part }
      : { type: "image", mimeType: part.mimeType, data: part.data },
  )
}

function attachmentBlock(attachment: PromptAttachment): Record<string, unknown> {
  const { name, mimeType, data } = attachment
  if (mimeType.startsWith("image/")) return { type: "image", mimeType, data }
  const uri = `attachment:///${encodeURIComponent(name)}`
  if (mimeType.startsWith("text/") || mimeType === "application/json") {
    return {
      type: "resource",
      resource: { uri, mimeType, text: Buffer.from(data, "base64").toString("utf8") },
    }
  }
  return { type: "resource", resource: { uri, mimeType, blob: data } }
}

/** Why a lifecycle call could not be answered, in the vocabulary of the end it causes. */
type TransportFailure = "peer_closed" | "peer_error" | "peer_timeout" | "protocol_error"

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
}

interface PendingTurn {
  readonly resolve: (result: TurnResult) => void
  readonly settled: Promise<TurnResult>
}

interface ResolvedOptions extends AgentSessionOptions {
  readonly sessionId: string
  readonly cancelTimeoutMs: number
  readonly terminateGraceMs: number
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function refuse(field: string, message: string): never {
  throw new TypeError(`agent session ${field}: ${message}`)
}

/**
 * §8's budget is declared, never inferred, so a budget this harness cannot compare is a harness
 * defect and refuses the start instead of silently enforcing something else.
 */
function assertBudget(budget: SessionBudget): void {
  for (const field of ["maxCostUsd", "maxTokens"] as const) {
    const value = budget[field]
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      refuse(`budget.${field}`, "must be a non-negative finite number")
    }
  }
}

function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value
  Object.freeze(value)
  for (const entry of Object.values(value)) freezeDeep(entry)
  return value
}

/** A stop reason is the peer's own string; only a string settles a turn (§2: verbatim). */
function stopReasonOf(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const stopReason = value.stopReason
  return typeof stopReason === "string" ? stopReason : undefined
}

type UsageRead =
  | { readonly ok: true; readonly usage: AcpTokenUsage | undefined }
  | { readonly ok: false }

/**
 * ACP's per-turn `usage` on the idle transition. Absent or `null` means the agent reports none —
 * the schema says so — which is why it is not a failure. Present but unreadable is: a budget that
 * cannot measure the turn cannot be said to be enforced, so the session says so instead.
 */
function readUsage(value: unknown): UsageRead {
  if (value === undefined || value === null) return { ok: true, usage: undefined }
  if (!isRecord(value)) return { ok: false }
  const total = value.totalTokens
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return { ok: false }
  const count = (field: string): number => {
    const reported = value[field]
    return typeof reported === "number" && Number.isFinite(reported) && reported >= 0 ? reported : 0
  }
  const cachedReadTokens = count("cachedReadTokens")
  return {
    ok: true,
    usage: {
      totalTokens: total,
      inputTokens: count("inputTokens"),
      outputTokens: count("outputTokens"),
      ...(cachedReadTokens > 0 ? { cachedReadTokens } : {}),
    },
  }
}

function turnTokens(usage: AcpTokenUsage): number {
  return Math.max(0, usage.totalTokens - (usage.cachedReadTokens ?? 0))
}

/** The refusal one transport failure amounts to, as an end reason and legible prose. */
function transportRefusal(error: unknown): SessionRefusal & { readonly code: TransportFailure } {
  if (error instanceof AcpPeerClosedError) return { code: "peer_closed", message: error.message }
  if (error instanceof AcpRpcError) return { code: "peer_error", message: error.message }
  if (error instanceof AcpTimeoutError) return { code: "peer_timeout", message: error.message }
  return {
    code: "protocol_error",
    message: error instanceof Error ? error.message : String(error),
  }
}

/** The refusal code a turn reports when the session ended for `reason`. */
function refusalCodeFor(reason: SessionEndReason): SessionRefusalCode {
  switch (reason) {
    case "turn_completed":
    case "closed":
      return "session_ended"
    default:
      return reason
  }
}

/** Bounded wait on an existing promise: the deadline ends the wait, never a turn. */
async function settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
    timer.unref()
  })
  try {
    await Promise.race([promise, deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** One lifecycle exchange: the answer, or the refusal that stops the session from starting. */
async function exchange(
  transport: AcpTransport,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly refusal: SessionRefusal }
> {
  try {
    return { ok: true, result: await transport.request(method, params, { timeoutMs }) }
  } catch (error) {
    return { ok: false, refusal: transportRefusal(error) }
  }
}

/**
 * Starts the lifecycle's first two steps over a peer, and hands out the session they open.
 *
 * A start that cannot finish ends the peer it was given: a session that never existed must not
 * leave a process behind, which is the same rule every other end path follows.
 */
export async function startAgentSession(options: AgentSessionOptions): Promise<SessionStart> {
  const lifecycleTimeoutMs = options.lifecycleTimeoutMs ?? LIFECYCLE_TIMEOUT_MS
  const cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS
  const terminateGraceMs = options.terminateGraceMs ?? TERMINATE_GRACE_MS
  assertBudget(options.budget)

  const abandon = async (refusal: SessionRefusal): Promise<SessionStart> => {
    await options.transport.terminate(terminateGraceMs)
    return { ok: false, refusal }
  }

  const initialized = await exchange(
    options.transport,
    "initialize",
    { protocolVersion: 1, clientCapabilities: {} },
    lifecycleTimeoutMs,
  )
  if (!initialized.ok) return abandon(initialized.refusal)
  const protocolVersion = isRecord(initialized.result)
    ? initialized.result.protocolVersion
    : undefined
  if (typeof protocolVersion !== "number") {
    return abandon({
      code: "protocol_error",
      message: "the peer's initialize did not name a protocol version",
    })
  }

  const created = await exchange(
    options.transport,
    "session/new",
    { cwd: options.cwd ?? process.cwd(), mcpServers: [] },
    lifecycleTimeoutMs,
  )
  if (!created.ok) return abandon(created.refusal)
  const sessionId = isRecord(created.result) ? created.result.sessionId : undefined
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return abandon({
      code: "protocol_error",
      message: "the peer's session/new did not name a session id",
    })
  }

  return {
    ok: true,
    session: createSession({ ...options, sessionId, cancelTimeoutMs, terminateGraceMs }),
  }
}

function createSession(options: ResolvedOptions): AgentSession {
  const { audit, transport, agentId, adapter, grants, budget, sessionId } = options
  const { cancelTimeoutMs, terminateGraceMs } = options

  const events: AcpNotification[] = []
  /** Everyone following the stream as it grows: main's event route, and nothing else (M4). */
  const followers = new Set<(event: AcpNotification) => void>()
  const ended = defer<SessionEnd>()

  let state: SessionState = "ready"
  let spend: SessionUsage = Object.freeze({ tokens: 0, costUsd: 0 })
  let completedTurns = 0
  let cancelRequested = false
  let turn: PendingTurn | undefined
  let end: SessionEnd | undefined
  let ending: Promise<SessionEnd> | undefined

  function usageNow(): SessionUsage {
    return Object.freeze({ tokens: spend.tokens, costUsd: spend.costUsd })
  }

  /** §4 f: which §8 maximum was crossed, in a fixed order, or `undefined` when neither was. */
  function limitTripped():
    | {
        readonly limit: SessionLimitName
        readonly observed: number
        readonly maximum: number
        readonly message: string
      }
    | undefined {
    if (spend.costUsd > budget.maxCostUsd) {
      return {
        limit: "cost",
        observed: spend.costUsd,
        maximum: budget.maxCostUsd,
        message: `the session spent ${spend.costUsd} USD, over the declared maximum ${budget.maxCostUsd} USD`,
      }
    }
    if (spend.tokens > budget.maxTokens) {
      return {
        limit: "tokens",
        observed: spend.tokens,
        maximum: budget.maxTokens,
        message: `the turn spent ${spend.tokens} tokens, over the declared maximum ${budget.maxTokens}`,
      }
    }
    return undefined
  }

  /** Settles the one turn in flight, if there is one. Never resolves a turn twice. */
  function settleTurn(result: TurnResult): void {
    const pending = turn
    turn = undefined
    if (state !== "ended") state = "ready"
    pending?.resolve(result)
  }

  /**
   * The one way out. Fixes the outcome, seals the stream, settles the turn, ends the peer with a
   * bound, and only then writes §7's `session.end` — so the record can say what was observed.
   */
  function finish(
    outcome: SessionOutcome,
    reason: SessionEndReason,
    detail: string,
    closure: "close" | "terminate",
  ): Promise<SessionEnd> {
    if (end !== undefined) return Promise.resolve(end)
    if (ending !== undefined) return ending
    state = "ended"
    settleTurn({ ok: false, refusal: { code: refusalCodeFor(reason), message: detail } })

    const exiting =
      closure === "close"
        ? transport.close(terminateGraceMs)
        : transport.terminate(terminateGraceMs)
    ending = exiting.then((observed) => {
      const settled: SessionEnd = Object.freeze({
        outcome,
        reason,
        detail: `${detail} (${observed})`,
      })
      end = settled
      audit.append({
        event: "session.end",
        agentId,
        adapter,
        sessionId,
        grants: [...grants],
        outcome,
      })
      ended.resolve(settled)
      return settled
    })
    return ending
  }

  /** §8's `usage_update`: the session's cumulative cost, accounted only in USD. */
  function accountCost(update: Record<string, unknown>): void {
    const cost = update.cost
    if (!isRecord(cost)) return
    // The budget is declared in USD; no exchange rate is invented, so another currency is not
    // accounted. It stays in the event stream, which is where §2 puts everything the peer said.
    if (cost.currency !== "USD") return
    const amount = cost.amount
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return
    if (amount > spend.costUsd) spend = Object.freeze({ ...spend, costUsd: amount })
  }

  /** The turn's own end: §8's accounting first, then the one outcome it decides. */
  function settleFrom(
    stopReason: string | undefined,
    turnUsage: AcpTokenUsage | undefined,
    error: unknown,
  ): void {
    if (state === "ended" || turn === undefined) return
    if (turnUsage !== undefined) {
      spend = Object.freeze({ ...spend, tokens: spend.tokens + turnTokens(turnUsage) })
    }

    if (error !== undefined && error !== null) {
      void finish(
        "failed",
        "agent_error",
        `the agent reported an error: ${describe(error)}`,
        "terminate",
      )
      return
    }

    const tripped = limitTripped()
    if (tripped !== undefined) {
      audit.append({
        event: "session.limit",
        sessionId,
        limit: tripped.limit,
        observed: tripped.observed,
        maximum: tripped.maximum,
        reason: "budget_exceeded",
      })
      void finish("failed", "budget_exceeded", tripped.message, "terminate")
      return
    }

    if (stopReason === undefined || stopReason === "end_turn") {
      completedTurns += 1
      settleTurn({ ok: true, stopReason: "end_turn", usage: usageNow() })
      return
    }

    if (stopReason === "cancelled") {
      const asked = cancelRequested
      settleTurn({
        ok: false,
        refusal: {
          code: asked ? "client_cancel" : "peer_cancelled",
          message: asked
            ? `session ${sessionId} was cancelled`
            : "the agent reported the turn cancelled",
        },
      })
      // A cancel the harness asked for is ended by `cancel`, which knows it asked.
      if (!asked)
        void finish(
          "cancelled",
          "peer_cancelled",
          "the agent reported the turn cancelled",
          "terminate",
        )
      return
    }

    void finish("failed", "turn_stopped", `the turn stopped with ${stopReason}`, "terminate")
  }

  /**
   * Records one frame in the stream — a peer's, or the session layer's own — and hands the same
   * frozen envelope to every follower. One place, so a synthesized frame is recorded exactly as a
   * real one and no consumer can tell them apart by their position or their delivery.
   */
  function record(notification: AcpNotification): void {
    const recorded = freezeDeep(structuredClone(notification))
    events.push(recorded)
    // Followers see the same frozen envelope that was recorded, in the same order.
    for (const listener of [...followers]) listener(recorded)
  }

  /**
   * The terminal `state_update` a consumer needs and an ACP v1 peer never sends.
   *
   * ACP v1 reports a turn's end — its stop reason and its usage — in the response to
   * `session/prompt`, and emits no idle transition for it; v2 acknowledges the prompt and reports
   * the end on the stream. It is the same turn, so a consumer must see the same sequence either
   * way: the reducer closes an open message on the idle transition, and a stream without one
   * leaves every answer streaming forever, whatever the response said.
   *
   * That is why the frame is written here, at the session layer, and why it says so: `synthesized`
   * names this harness as its author and the reason it exists, so nobody later mistakes it for
   * something the agent sent. Nothing the peer did send is rewritten, and nothing is pushed down to
   * the consumer: what follows is exactly the sequence a v2 peer sends on its own.
   */
  function recordTurnEnd(
    stopReason: string | undefined,
    turnUsage: AcpTokenUsage | undefined,
  ): void {
    if (state === "ended") return
    record({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "state_update",
          state: "idle",
          ...(stopReason === undefined ? {} : { stopReason }),
          ...(turnUsage === undefined ? {} : { usage: turnUsage }),
        },
      },
      synthesized: { by: "session-layer", reason: SYNTHESIZED_TURN_END_REASON },
    })
  }

  /**
   * §2: the stream is persisted verbatim. Nothing is dropped, nothing is rewritten — and after the
   * end it cannot grow, which is what S4 e's "the event stream stops growing" means.
   */
  function onNotification(notification: AcpNotification): void {
    if (state === "ended") return
    record(notification)
    if (notification.method !== "session/update") return
    const params = notification.params
    // Another session's stream is kept, and not interpreted: this harness owns one session here.
    if (!isRecord(params) || params.sessionId !== sessionId) return
    const update = params.update
    if (!isRecord(update)) return
    if (update.sessionUpdate === "usage_update") {
      accountCost(update)
      return
    }
    if (update.sessionUpdate !== "state_update" || update.state !== "idle") return

    const reported = readUsage(update.usage)
    if (!reported.ok) {
      void finish(
        "failed",
        "protocol_error",
        "the agent's idle transition carried a usage this harness cannot read",
        "terminate",
      )
      return
    }
    settleFrom(stopReasonOf(update), reported.usage, update.error)
  }

  /**
   * §2's stream, live: the recording is replayed first and synchronously, so a route that starts
   * serving mid-session cannot miss what arrived between its snapshot and its subscription.
   */
  function follow(listener: (event: AcpNotification) => void): () => void {
    for (const recorded of events) listener(recorded)
    followers.add(listener)
    return () => {
      followers.delete(listener)
    }
  }

  function prompt(
    text: string,
    attachments: readonly PromptAttachment[] = [],
  ): Promise<TurnResult> {
    if (state === "ended") {
      return Promise.resolve({
        ok: false,
        refusal: { code: "session_ended", message: `session ${sessionId} has ended` },
      })
    }
    if (state === "running") {
      return Promise.resolve({
        ok: false,
        refusal: {
          code: "turn_in_progress",
          message: `session ${sessionId} is already running a turn`,
        },
      })
    }

    state = "running"
    const deferred = defer<TurnResult>()
    turn = { resolve: deferred.resolve, settled: deferred.promise }
    // No deadline: a turn ends on an event — its idle transition, the peer's death, a cancel or
    // the kill switch — and a long legitimate turn must not be turned into a failure by a clock.
    void transport
      .request(
        "session/prompt",
        { sessionId, prompt: [{ type: "text", text }, ...attachments.flatMap(documentBlocks)] },
        { timeoutMs: 0 },
      )
      .then(
        (result) => {
          // A v1 peer reports the whole turn in the response; a v2 peer acknowledges the prompt and
          // reports the end in the idle transition. Only a response that names a stop reason settles.
          const stopReason = stopReasonOf(result)
          if (stopReason === undefined) return
          // The idle transition already settled this turn: the stream is uniform already, and a
          // second terminal frame would be a duplicate, not a normalization.
          if (turn === undefined) return
          // A v1 response carries the turn's `usage` too, and §8's budget has to measure that turn
          // exactly as it measures an idle transition's: read here, unreadable is a session failure.
          const reported = readUsage(isRecord(result) ? result.usage : undefined)
          if (!reported.ok) {
            void finish(
              "failed",
              "protocol_error",
              "the agent's prompt response carried a usage this harness cannot read",
              "terminate",
            )
            return
          }
          // The end this peer reported off-stream is written into the stream, marked as the session
          // layer's own, so the sequence a consumer reads is the one a v2 peer sends.
          recordTurnEnd(stopReason, reported.usage)
          settleFrom(stopReason, reported.usage, undefined)
        },
        (error: unknown) => {
          if (turn === undefined) return
          const failure = transportRefusal(error)
          void finish("failed", failure.code, failure.message, "terminate")
        },
      )
    return deferred.promise
  }

  function cancel(): Promise<SessionEnd> {
    if (end !== undefined) return Promise.resolve(end)
    if (ending !== undefined) return ending
    cancelRequested = true
    transport.notify("session/cancel", { sessionId })
    const running = turn
    // Bounded: a peer that never reports the cancelled turn still gets the session ended.
    const asked =
      running === undefined ? Promise.resolve() : settleWithin(running.settled, cancelTimeoutMs)
    return asked.then(() =>
      finish(
        "cancelled",
        "client_cancel",
        `the client cancelled session ${sessionId}`,
        "terminate",
      ),
    )
  }

  function kill(): Promise<SessionEnd> {
    if (end !== undefined) return Promise.resolve(end)
    if (ending !== undefined) return ending
    // §8: the peer is told first — the same `session/cancel` a user's cancel sends — and then the
    // session stops accepting its updates and takes the process down.
    transport.notify("session/cancel", { sessionId })
    return finish("killed", "kill_switch", `the kill switch cut session ${sessionId}`, "terminate")
  }

  function close(): Promise<SessionEnd> {
    if (end !== undefined) return Promise.resolve(end)
    if (ending !== undefined) return ending
    // Closing a session mid-turn is a cancellation of that turn, and the outcome says so.
    if (turn !== undefined) return cancel()
    const reason: SessionEndReason = completedTurns > 0 ? "turn_completed" : "closed"
    return finish(
      "completed",
      reason,
      `session ${sessionId} closed after ${completedTurns} completed turn(s)`,
      "close",
    )
  }

  transport.onNotification(onNotification)
  transport.onClose((detail) => {
    if (state === "ended") return
    void finish("failed", "peer_closed", detail, "terminate")
  })
  audit.append({ event: "session.start", agentId, adapter, sessionId, grants: [...grants] })

  return {
    id: sessionId,
    agentId,
    adapter,
    get state() {
      return state
    },
    budget: Object.freeze({ maxCostUsd: budget.maxCostUsd, maxTokens: budget.maxTokens }),
    get usage() {
      return usageNow()
    },
    events: () => Object.freeze([...events]),
    follow,
    prompt,
    cancel,
    kill,
    close,
    end: () => end,
    whenEnded: () => ended.promise,
  }
}

/** The agent's own prose, bounded: it is untrusted text, and it is only ever a message. */
function describe(error: unknown): string {
  const message =
    isRecord(error) && typeof error.message === "string" ? error.message : "no message"
  return message.slice(0, 200)
}
