import type { SessionBudget } from "./agent-session.ts"
import type { CapabilityPermissions } from "./capability.ts"

/**
 * The team as data (S2) and the delegation the director makes to it (S2, S7 A7) — types only, no
 * runtime code.
 *
 * S2 says the workers are first-class definitions in a repository artifact rather than prose in a
 * prompt, "so the harness can check them": a JSON team manifest whose schema lives here, loaded
 * and verified by `apps/backend` before any delegation is accepted. This file fixes that artifact's
 * shape, the delegation request and its seven refusals, and the four-field report a worker owes
 * back.
 *
 * Where the shapes fit §1 and where they deliberately do not:
 *  - `capabilities` **is** §1.2's permissions object, reused rather than restated: a worker's
 *    permissions are the same declaration a capability makes, validated by the same reader and
 *    narrowed by the delegation (contract §3 `tools`, §1.2 `fs.read`/`fs.write`),
 *  - a worker entry is **not** a §1.1 capability manifest. A worker is not installed, verified,
 *    versioned or updated: it is a running arrangement of capabilities that already exist, so it
 *    has no `integrity`, no `platforms` and no `updates`. It names capabilities by id instead of
 *    shipping them, which is why S2's check is "a capability that is not registered",
 *  - `budget` **is** §8's `SessionBudget`, the same declaration the session layer enforces per
 *    turn (S2 g): a delegation that cannot name its budget cannot start a session, and the
 *    delegation does not get a second, softer budget of its own.
 */

/** S2 `domain`: the closed enum a worker entry may declare. */
export type WorkerDomain = "research" | "writing" | "review"

/**
 * One skill a worker may load, pinned: `id`, the `version` and the `sha256` of the document's
 * exact bytes (§3 c). The harness verifies the pin before the load; the delegation cannot relax it.
 */
export interface WorkerSkillRef {
  readonly id: string
  readonly version: string
  /** `sha256` over the document's exact bytes, 64 lowercase hex characters (§1.1 `integrity`). */
  readonly sha256: string
}

/**
 * S2's worker entry, with exactly the six fields S2's table names and no others.
 *
 * `scope` is the workspace surface the worker may touch at all — repository-relative paths or
 * globs, validated against the granted workspace root (§3) — and `capabilities` is the §1.2
 * permission set it declares, which may only narrow what `scope` already bounds. A delegation
 * narrows both again; nothing here widens at delegation time.
 */
export interface TeamWorker {
  /** Reverse-DNS, globally unique, immutable (the shape §1.1 gives a capability `id`). */
  readonly id: string
  readonly domain: WorkerDomain
  /** Explicit repository-relative paths or globs; `**` is rejected (§1.2). */
  readonly scope: readonly string[]
  /** The skills it may load, pinned. An empty list means it loads none. */
  readonly skills: readonly WorkerSkillRef[]
  /** The capability ids it may call. An empty list means it calls none. */
  readonly tools: readonly string[]
  /** §1.2-shaped declared permissions, shown before consent. */
  readonly capabilities: CapabilityPermissions
}

/**
 * The director's instructions, pinned the way a worker's skill is (S1, S3 b).
 *
 * S1 says the director's instructions are committed data too, not prose assembled into a prompt:
 * the document lives in the repository, its `sha256` is the pin the roster records, and the
 * harness measures the bytes again before every load — so a tampered directive is refused by
 * digest rather than followed (S3 b, S3 c). The shape is the worker pin's, deliberately: one rule
 * for "which bytes may be loaded" and no second one for the director.
 */
export type DirectorDirectiveRef = WorkerSkillRef

/**
 * S1's director, as the same artifact records it: a **grant fact, not a prompt sentence**.
 *
 * The director's grant is exactly one tool capability and no permissions at all — no `fs.read`,
 * no `fs.write`, no `net.hosts`, no `process.spawn`, no `secrets`, no `ui` — which is what makes
 * "it can only think and delegate" checkable instead of promised. `apps/backend`'s team reader
 * refuses a manifest that says otherwise, and the permission gate refuses a worker tool called by
 * a director grant (S4 c).
 */
export interface DirectorDefinition {
  /** The agent id a director session runs as, e.g. `aivora.director.agency` (S1). */
  readonly agentId: string
  /**
   * The one capability id the director session is granted. It is also the one tool id the grant
   * exposes, because S1's grant is exactly that one tool: there is no second entry to diverge from.
   */
  readonly capabilityId: string
  /** Always empty: S1 grants the director no §1.2 permission. */
  readonly permissions: CapabilityPermissions
  /**
   * The one document the director runs on, pinned (S1, S3 b). A director whose directive does not
   * verify has no instructions and therefore no session: the load refuses with `digest_mismatch`.
   */
  readonly directive: DirectorDirectiveRef
}

/** S2's team manifest artifact: the director's grant and the worker roster, in one file. */
export interface TeamManifest {
  readonly director: DirectorDefinition
  readonly workers: readonly TeamWorker[]
}

/**
 * Why a team manifest was refused at load time (S2: "loaded and verified by the backend before any
 * delegation is accepted").
 *
 * The first four are the cases S2 and this slice's task name — a malformed worker, a duplicate
 * id, a capability that is not registered and a scope that escapes its root. `unsafe_scope` is
 * §1.2's own `**` rejection, kept distinct because it has a different fix. `invalid_team` and
 * `invalid_director_grant` cover the two things that are not a worker at all: the artifact as a
 * whole, and S1's grant.
 */
export type TeamRefusalCode =
  | "invalid_team"
  | "invalid_worker"
  | "duplicate_worker"
  | "unsafe_scope"
  | "scope_outside_root"
  | "unregistered_capability"
  | "invalid_director_grant"
/** A refused team manifest, naming the offending field and echoing no value (as §1.1 refusals do). */
export interface TeamRefusal {
  readonly code: TeamRefusalCode
  /** Dotted path of the offending field, e.g. `workers.2.scope.0` or `director.tools`. */
  readonly field: string
  readonly message: string
}

/**
 * S2 (f): the acceptance criteria a delegation must carry — the command and the expected
 * observation that would show the work done. A delegation without both is refused, because
 * otherwise nothing could ever say whether it succeeded.
 */
export interface DelegationAcceptance {
  /** The command the worker is expected to run, e.g. `pnpm vitest run copy`. */
  readonly command: string
  /** What that command must show for the delegation to count as done. */
  readonly expectedObservation: string
}

/**
 * One delegation the director makes: the bounded unit of work a worker session starts from.
 *
 * `paths`, `skills` and `tools` are what the director asks for; each must already be inside the
 * worker's own `scope`, `skills` and `tools`, which is why an over-asking delegation is refused
 * rather than trimmed (§3: grants are narrowed per session, never widened).
 */
export interface DelegationRequest {
  /** Stable id of this delegation; the completion quotes it back and the audit records it. */
  readonly delegationId: string
  /** The delegating session's agent id; delegating to itself is refused (S2 e). */
  readonly directorId: string
  readonly workerId: string
  /** The goal, as the director states it. Prose for the worker, never a permission. */
  readonly goal: string
  /** Repository-relative paths the worker may touch for this delegation. */
  readonly paths: readonly string[]
  /** Skill ids the delegation asks the worker to load; resolved to the roster's pins. */
  readonly skills: readonly string[]
  /** Capability ids the delegation asks to call. */
  readonly tools: readonly string[]
  readonly acceptance: DelegationAcceptance
  /** §8: the per-session cost and token budget, declared before the session starts (S2 g). */
  readonly budget: SessionBudget
}

/**
 * A delegation the harness accepted: the request with its scope resolved, so a later completion is
 * checked against what was granted and not what the worker says was granted.
 *
 * `skills` is the roster's pinned refs, not the ids the request named: the harness resolves the
 * pin, so a worker cannot substitute a digest.
 */
export interface AcceptedDelegation {
  readonly delegationId: string
  readonly directorId: string
  readonly workerId: string
  readonly goal: string
  readonly paths: readonly string[]
  readonly skills: readonly WorkerSkillRef[]
  readonly tools: readonly string[]
  readonly acceptance: DelegationAcceptance
  readonly budget: SessionBudget
}

/**
 * The seven ways a delegation is refused before a session starts, each naming one field of S2's
 * list: (a) an unknown worker, (b) a requested path outside the worker's scope, (c) a skill it may
 * not load, (d) a tool it may not call, (e) a delegation addressed to the director itself, (f) no
 * acceptance criteria, (g) no declared budget.
 *
 * `invalid_delegation` is the one addition: a request that is not a delegation at all (no id, no
 * goal, no worker field) is refused rather than read as one of the seven, and it is a harness
 * defect code, not a policy the seven describe.
 */
export type DelegationRefusalCode =
  | "invalid_delegation"
  | "unknown_worker"
  | "path_outside_scope"
  | "skill_not_granted"
  | "tool_not_granted"
  | "self_delegation"
  | "missing_acceptance_criteria"
  | "missing_budget"

/** A refused delegation: the code, the field it names, and prose a director can act on. */
export interface DelegationRefusal {
  readonly code: DelegationRefusalCode
  /** Dotted path of the offending field of the request, e.g. `paths.1` or `budget.maxTokens`. */
  readonly field: string
  readonly message: string
}

/** Where an accepted delegation stands: it was accepted, it completed, or it failed (S2). */
export type DelegationState = "accepted" | "completed" | "failed"

/** One delegation the harness knows about, with the state the completion moved it to. */
export interface DelegationRecord {
  readonly delegation: AcceptedDelegation
  readonly state: DelegationState
  /** Why it failed, when it did: the completion refusal that decided it. */
  readonly reason?: string
}

/** S2's four completion outcomes; `completed` is the only one that claims the work is done. */
export type WorkerOutcome = "completed" | "partial" | "blocked" | "failed"

/** S2's evidence entry: a command actually run, what it exited with, and what it printed. */
export interface CompletionEvidence {
  readonly command: string
  readonly exitCode: number
  readonly output: string
}

/**
 * S2's completion report: the four fields a worker must return, all of them, for a report to be a
 * completion at all. Absence is not an empty value: a report with no `evidence` is refused, and so
 * is one claiming `completed` while carrying a non-zero exit code or a path outside its scope.
 */
export interface WorkerCompletion {
  /** The delegation it completes; a report for an unknown delegation is refused. */
  readonly delegationId: string
  readonly workerId: string
  readonly outcome: WorkerOutcome
  /** The commands actually run. An empty list is an invalid completion (S2). */
  readonly evidence: readonly CompletionEvidence[]
  /** The repository-relative paths it actually touched; each must be inside the delegation. */
  readonly files: readonly string[]
  /** What could still go wrong. A risk line that contradicts a `completed` claim is refused. */
  readonly risk: readonly string[]
}

/**
 * Why a completion report is not a completion (S2's "invalid completion", made checkable).
 *
 * The first three are about the report itself; the last four are S2's rules: no evidence, a file
 * outside the delegation's scope, a `completed` claim with a failed command behind it, and a risk
 * line that contradicts the outcome it is attached to.
 */
export type CompletionRefusalCode =
  | "invalid_report"
  | "unknown_delegation"
  | "worker_mismatch"
  | "missing_evidence"
  | "file_outside_scope"
  | "failed_evidence"
  | "risk_contradicts_outcome"

/** A refused completion: the code, the offending field, and prose naming what is missing. */
export interface CompletionRefusal {
  readonly code: CompletionRefusalCode
  /** Dotted path of the offending field, e.g. `files.1`, `evidence.0.exitCode` or `risk.2`. */
  readonly field: string
  readonly message: string
}
