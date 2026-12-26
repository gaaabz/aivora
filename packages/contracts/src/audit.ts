import type { BrowserRefusalReason } from "./browser.ts"
import type {
  CapabilityPermissions,
  CapabilityTransition,
  CapabilityTransitionActor,
} from "./capability.ts"
import type { SkillRefusalCode } from "./skill.ts"
import type { WorkerOutcome } from "./team.ts"

/**
 * §7 audit shapes: append-only, local, queryable (types only, no runtime code).
 *
 * The minimum record set of §7 is here in full, plus the two fields every record needs to be
 * evidence rather than a note: `seq`, the order the log appended it in, and `timestamp`, the
 * moment it was appended. Writing the records is `apps/backend`'s `audit-log.ts`; this file
 * only fixes the shapes both sides agree on.
 *
 * The rules these shapes make structural:
 *  - `tool.call` carries `argumentsDigest`, never the arguments: there is no `arguments` field
 *    anywhere in this file, so a record holding one is not a §7 record (§4 d),
 *  - a record is never rewritten or removed, which is why nothing here describes an update,
 *    a deletion or a rotation,
 *  - §4 g may add records and fields to §7's minimum, never replace them.
 */

/** The seven events §7's table names; `session.start` and `session.end` are one row, two events. */
export type AuditEvent =
  | "capability.transition"
  | "capability.consent"
  | "session.start"
  | "session.end"
  | "session.limit"
  // T10's addition to §7's table: one skill load, verified from the document's bytes (S3 b).
  | "skill.load"
  | "tool.call"
  | "webview.navigate"
  // S5 b/T12's addition to §7's table: a document the embedded browser refused to load.
  | "webview.refused"
  | "secret.resolve"
  // §4 g's additions: a delegation accepted or refused, and a worker completion (§2).
  | "delegation"
  | "completion"

/**
 * §7 `tool.call` result status: the permission decision (`allowed`/`denied`) plus the one
 * outcome a permitted call can still have, a dispatch that failed.
 */
export type ToolCallResultStatus = "allowed" | "denied" | "failed"

/** §7 `session.end` outcome. `killed` is the kill switch's (§8, S4 e). */
export type SessionOutcome = "completed" | "cancelled" | "killed" | "failed"

/** §7 `secret.resolve` outcome: a handle is granted, refused, or simply not there (§6). */
export type SecretResolutionOutcome = "granted" | "denied" | "missing"

/**
 * §7 `capability.transition`: id, version, from, to, actor, reason — the shape §1.3 transitions
 * are already returned in, plus `result` because a refused attempt is recorded too.
 */
export interface AuditCapabilityTransitionRecord extends CapabilityTransition {
  readonly event: "capability.transition"
  readonly seq: number
  readonly timestamp: string
}

/** §7 `capability.consent`: what the user granted, to which version, and that they did (§1.2). */
export interface AuditCapabilityConsentRecord {
  readonly event: "capability.consent"
  readonly id: string
  readonly version: string
  /** The permissions as granted, listed before consent was asked. */
  readonly permissions: CapabilityPermissions
  readonly actor: CapabilityTransitionActor
  readonly seq: number
  readonly timestamp: string
}

/** §7 `session.start`: which agent, over which adapter, with what it may do (§2, §3). */
export interface AuditSessionStartRecord {
  readonly event: "session.start"
  readonly agentId: string
  readonly adapter: string
  readonly sessionId: string
  /** The capability ids this session was granted, nothing above them (§3). */
  readonly grants: readonly string[]
  readonly seq: number
  readonly timestamp: string
}

/** §7 `session.end`: the same facts, plus how the session ended. */
export interface AuditSessionEndRecord {
  readonly event: "session.end"
  readonly agentId: string
  readonly adapter: string
  readonly sessionId: string
  readonly grants: readonly string[]
  readonly outcome: SessionOutcome
  readonly seq: number
  readonly timestamp: string
}

/** Which §8 maximum a `session.limit` record reports: the budget's two halves. */
export type SessionLimitName = "cost" | "tokens"

/**
 * §4 f/§4 g addition to §7's table: a §8 limit the harness enforced.
 *
 * A session whose cost or token budget is crossed ends with `failed` and the reason
 * `budget_exceeded`; this record is the evidence of the crossing, naming which maximum, what was
 * observed and the maximum it was compared against. It is an addition, never a replacement: the
 * `session.end` record that follows it is still §7's.
 */
export interface AuditSessionLimitRecord {
  readonly event: "session.limit"
  readonly sessionId: string
  readonly limit: SessionLimitName
  /** What the harness measured, in the limit's own unit: USD for `cost`, tokens for `tokens`. */
  readonly observed: number
  /** The maximum the delegation declared for that unit. */
  readonly maximum: number
  readonly reason: "budget_exceeded"
  readonly seq: number
  readonly timestamp: string
}

/**
 * T10's addition to §7's table: one skill load (S3 b, S3 c).
 *
 * §7's record set is closed, so a skill load is recorded as an **addition**, the way
 * `session.limit` was: never by amending an existing record. It carries the digest the load
 * verified against — the only thing worth recording about a document — and never the document: a
 * skill's text is untrusted content (§3), and the log's discipline is digests, never content.
 *
 * A refused load with reason `digest_mismatch` is the evidence S3 c asks for, beside the
 * `capability.transition` to `failed` that the same refusal caused. The observed digest lives in
 * the refusal the session received, where an operator can act on it.
 */
export interface AuditSkillLoadRecord {
  readonly event: "skill.load"
  readonly id: string
  readonly version: string
  /** The digest the load verified against: 64 lowercase hex characters (S3 b). */
  readonly sha256: string
  readonly result: "loaded" | "refused"
  /** `verified` for a load, or the refusal code that stopped it (S3 c names `digest_mismatch`). */
  readonly reason: "verified" | SkillRefusalCode
  readonly seq: number
  readonly timestamp: string
}

/**
 * §7 `tool.call`: capability id, tool name, arguments digest, duration, result status.
 *
 * `argumentsDigest` is `sha256` over a canonical (key-sorted) JSON form of the arguments,
 * recorded as 64 lowercase hex characters — the arguments themselves are never a field here.
 * `reason` is §4 g's addition: the machine-readable why (`fs.write` for a denial, `permitted`
 * for an allowance, `dispatch-failed` for a permitted call that threw).
 */
export interface AuditToolCallRecord {
  readonly event: "tool.call"
  readonly capabilityId: string
  readonly tool: string
  readonly argumentsDigest: string
  readonly durationMs: number
  readonly result: ToolCallResultStatus
  readonly reason: string
  readonly seq: number
  readonly timestamp: string
}

/** §7 `webview.navigate`: one navigation of one profile's page (§5). */
export interface AuditWebviewNavigateRecord {
  readonly event: "webview.navigate"
  readonly profile: string
  readonly url: string
  readonly seq: number
  readonly timestamp: string
}

/**
 * T12's addition to §7's table (S5 b): a document the browser refused, and why.
 *
 * §7's `webview.navigate` records what loaded. S5 b requires that a refusal "names the blocked
 * origin and is audited", and a refused document never loaded, so recording it as a navigation
 * would be a false record of what happened. This is an addition, in the shape §4 g allows:
 * a new event, never a rewritten one.
 *
 * `origin` is the blocked origin, absent when the refusal was not about one (an unparseable URL,
 * a failed load). `url` is the document that was refused, so the record needs no prose.
 */
export interface AuditWebviewRefusedRecord {
  readonly event: "webview.refused"
  readonly profile: string
  readonly url: string
  readonly origin?: string
  readonly reason: BrowserRefusalReason
  readonly seq: number
  readonly timestamp: string
}

/** §7 `secret.resolve`: which handle was asked for, never its value (§6). */
export interface AuditSecretResolveRecord {
  readonly event: "secret.resolve"
  readonly capabilityId: string
  readonly handle: string
  readonly outcome: SecretResolutionOutcome
  readonly seq: number
  readonly timestamp: string
}

/**
 * §4 g addition to §7's table: a delegation accepted or refused.
 *
 * Same discipline as every other record in this file: the request's **digest** and never its
 * arguments (a goal, a path list, a budget can hold anything), plus the actor, the target worker
 * and the reason. A refused delegation is recorded here too — that is the point of recording it.
 */
export interface AuditDelegationRecord {
  readonly event: "delegation"
  readonly delegationId: string
  /** The delegating session's agent id (S2 e). */
  readonly directorId: string
  readonly workerId: string
  readonly result: "accepted" | "refused"
  /** The refusal code of a refused delegation, or the acceptance's own reason. */
  readonly reason: string
  /** `sha256` over the canonical JSON of the request: 64 lowercase hex characters. */
  readonly requestDigest: string
  readonly seq: number
  readonly timestamp: string
}

/**
 * §4 g addition to §7's table: a worker completion, accepted or refused.
 *
 * The report's digest stands in for its prose — evidence output and risk lines are untrusted text
 * and never enter the log. `outcome` is the one-word claim the report made (or `unreported` when
 * the report itself could not be read), `result` is the harness's decision on it, and `reason` is
 * the refusal code that decided a refusal.
 */
export interface AuditCompletionRecord {
  readonly event: "completion"
  readonly delegationId: string
  readonly workerId: string
  readonly outcome: WorkerOutcome | "unreported"
  readonly result: "accepted" | "refused"
  readonly reason: string
  /** `sha256` over the canonical JSON of the report: 64 lowercase hex characters. */
  readonly reportDigest: string
  readonly seq: number
  readonly timestamp: string
}

/** One appended record, whatever its event. */
export type AuditRecord =
  | AuditCapabilityTransitionRecord
  | AuditCapabilityConsentRecord
  | AuditSessionStartRecord
  | AuditSessionEndRecord
  | AuditSessionLimitRecord
  | AuditSkillLoadRecord
  | AuditToolCallRecord
  | AuditWebviewNavigateRecord
  | AuditWebviewRefusedRecord
  | AuditSecretResolveRecord
  | AuditDelegationRecord
  | AuditCompletionRecord

/** `Omit` that distributes over a union, so each record keeps its own fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * A record as it is handed to the log: everything the writer knows. The log supplies `seq`
 * and `timestamp` — the two facts only the append can establish.
 */
export type AuditRecordInput = DistributiveOmit<AuditRecord, "seq" | "timestamp">
