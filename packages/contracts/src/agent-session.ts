import type { SessionOutcome } from "./audit.ts"

/**
 * The ACP session boundary (contract §2) and the limits §8 puts on it (types only, no runtime code).
 *
 * `docs/HARNESS-CONTRACT.md` §2 makes ACP the only agent boundary and lists the lifecycle the
 * harness implements: initialize, session/new, prompt, the update stream, cancel, close. This file
 * fixes the wire shapes that lifecycle is spoken in, plus what a session reports when it ends and
 * how much it may spend before it is cut.
 *
 * Two rules are structural here:
 *  - an event stream is persisted verbatim (§2), so a notification is described as the JSON-RPC
 *    envelope a peer sent, not as a summary of it — there is no "decoded" twin of these types, and
 *    a frame the session layer had to write is marked as such instead of passing for a peer's,
 *  - a session ends with exactly one of §7's four outcomes and a reason (§4 e, §4 f), so a reader
 *    can tell a completed turn from a cancelled one, a kill from a failure, and a spent budget
 *    from an agent that crashed.
 */

/** JSON-RPC request id, as ACP uses it: a number this client assigns. */
export type AcpRequestId = number

/** The error object a JSON-RPC response carries; `message` is the peer's own prose. */
export interface AcpProtocolError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

/** A request the harness sends: initialize, session/new, session/prompt. */
export interface AcpRequest {
  readonly jsonrpc: "2.0"
  readonly id: AcpRequestId
  readonly method: string
  readonly params?: unknown
}

/** A peer's answer, or the error that refused it. */
export interface AcpSuccessResponse {
  readonly jsonrpc: "2.0"
  readonly id: AcpRequestId
  readonly result: unknown
}

export interface AcpErrorResponse {
  readonly jsonrpc: "2.0"
  readonly id: AcpRequestId
  readonly error: AcpProtocolError
}

/**
 * How a frame in the stream that the peer did not send is marked.
 *
 * ACP's two dialects report a turn's end in different places: v1 in the `session/prompt` response,
 * v2 in an idle `state_update` on the stream. The harness the consumer reads is one stream, so the
 * session layer writes the missing terminal frame itself — and says so here, so a frame nobody's
 * agent sent is never read as one that was. Only the session layer writes this field; a peer's own
 * envelope never carries it.
 */
export interface AcpSynthesis {
  /** Who wrote the frame: this harness's session layer, never an agent. */
  readonly by: "session-layer"
  /** Why it had to be written: what the peer did instead of sending it. */
  readonly reason: string
}

/**
 * A peer notification: `session/update` carries the event stream, `session/cancel` (client to
 * agent) stops the running turn. Notifications have no id, which is why they can be persisted as
 * they arrived and replayed verbatim.
 */
export interface AcpNotification {
  readonly jsonrpc: "2.0"
  readonly method: string
  readonly params?: unknown
  /** Present only on a frame the session layer synthesized; absent on every frame a peer sent. */
  readonly synthesized?: AcpSynthesis
}

/** Every message either side puts on the wire, for a reader documenting the transport. */
export type AcpMessage = AcpRequest | AcpSuccessResponse | AcpErrorResponse | AcpNotification

/**
 * ACP's `StopReason`: why a turn stopped. `end_turn` is the only one that means "finished what it
 * was asked"; the rest are reported as a stopped turn, named in the end detail.
 */
export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled"

/**
 * ACP's per-turn `usage` on the idle transition: token counts for the foreground work that just
 * completed. The harness adds `totalTokens` minus `cachedReadTokens` to the session's spend: the
 * cached context an agent reads again on every turn is not that turn's consumption.
 */
export interface AcpTokenUsage {
  readonly totalTokens: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedReadTokens?: number
}

/**
 * ACP's `Cost`, as `usage_update` carries it. `amount` is the session's cumulative spend and
 * `currency` an ISO 4217 code; the harness accounts it only when it is `USD`, because §8's budget
 * is declared in USD and no exchange rate is invented here.
 */
export interface AcpCost {
  readonly amount: number
  readonly currency: string
}

/**
 * Where a session is: `starting` until initialize and session/new have answered (a session is
 * only handed to a caller at `ready`), `running` for the one turn in flight, `ended` once it has
 * an outcome. An ended session accepts no further update and runs no further turn.
 */
export type SessionState = "starting" | "ready" | "running" | "ended"

/**
 * §8's per-session budget, declared before the session starts (S2 g) and enforced per turn: every
 * turn's reported usage is added and the session is cut as soon as either maximum is crossed.
 */
export interface SessionBudget {
  /** The session's cost ceiling, in USD. */
  readonly maxCostUsd: number
  /** The session's token ceiling, counted from each turn's reported `totalTokens`. */
  readonly maxTokens: number
}

/** What a session has spent so far, as the harness measured it from the peer's own reports. */
export interface SessionUsage {
  readonly costUsd: number
  readonly tokens: number
}

/**
 * Why a session ended. Every value but `turn_completed` and `closed` is also available as a
 * refusal code, so a turn that is cut by one of them reports the same word the session ended with.
 */
export type SessionEndReason =
  /** The turn finished on its own and the session was closed. */
  | "turn_completed"
  /** The session was closed before any turn ran. */
  | "closed"
  /** The harness was asked to cancel (`session/cancel` was sent). */
  | "client_cancel"
  /** The agent reported its own turn cancelled. */
  | "peer_cancelled"
  /** §8's kill switch (S4 e). */
  | "kill_switch"
  /** §8's per-turn budget was crossed (S4 f); the `session.limit` record says which one. */
  | "budget_exceeded"
  /** The peer exited or closed its stream. */
  | "peer_closed"
  /** The peer answered a request with a JSON-RPC error. */
  | "peer_error"
  /** The peer did not answer a lifecycle request in time. */
  | "peer_timeout"
  /** A message the harness could not read as ACP. */
  | "protocol_error"
  /** The agent reported an error in its idle transition. */
  | "agent_error"
  /** The turn stopped for a reason that is not a completion; the detail names it. */
  | "turn_stopped"

/**
 * Why a call into a session did not do what it asked: a reason a session ended, plus the two that
 * are only ever refusals (nothing ran because the session was already over, or busy).
 */
export type SessionRefusalCode = SessionEndReason | "session_ended" | "turn_in_progress"

/**
 * A refused call, in the shape the rest of the backend carries refusals in: a machine code and
 * legible prose. The prose never carries a peer's arguments or any value the refusal does not
 * have to name.
 */
export interface SessionRefusal {
  readonly code: SessionRefusalCode
  readonly message: string
}

/**
 * What a session ended with: §7's outcome, the reason that decided it, and prose naming what the
 * harness observed (the peer's exit, the numbers a budget crossed).
 */
export interface SessionEnd {
  readonly outcome: SessionOutcome
  readonly reason: SessionEndReason
  readonly detail: string
}

/** What one turn answered: how it stopped and what it cost, or why it did not finish. */
export type TurnResult =
  | { readonly ok: true; readonly stopReason: AcpStopReason; readonly usage: SessionUsage }
  | { readonly ok: false; readonly refusal: SessionRefusal }
