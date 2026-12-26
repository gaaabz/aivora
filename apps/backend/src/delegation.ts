import type {
  AcceptedDelegation,
  CompletionEvidence,
  CompletionRefusal,
  DelegationAcceptance,
  DelegationRecord,
  DelegationRefusal,
  SessionBudget,
  TeamWorker,
  WorkerCompletion,
  WorkerOutcome,
  WorkerSkillRef,
} from "@aivora/contracts"
import type { AuditLog } from "./audit-log.ts"
import { argumentsDigest } from "./canonical-json.ts"
import { grantsPath } from "./scope-paths.ts"
import type { Team } from "./team-manifest.ts"

/**
 * Delegation as a checked operation (S2 / S7 A7 / T9).
 *
 * The director's only tool is a delegation, and a delegation is not a message: it is a request the
 * harness reads, narrows against a worker the roster already names, refuses when it over-asks, and
 * records. This file is that path, end to end:
 *
 *  - `delegate` refuses S2's seven invalid delegations **before anything starts** — no session, no
 *    worker context, no file touched — each with its own code and the field it names,
 *  - `complete` reads S2's four-field report and refuses the three ways a report is not a
 *    completion (no evidence, a file outside the delegation's scope, a claim its own evidence or
 *    risk line contradicts), then records the report as `failed` instead,
 *  - both decisions are appended to the same append-only audit as §7's records (§4 g), holding the
 *    request's or report's **digest** and never its prose.
 *
 * The per-turn budget is not re-implemented here: the accepted delegation carries §8's
 * `SessionBudget`, which is the declaration `agent-session.ts` enforces. This file's job is only
 * to refuse a delegation that arrives without one (S2 g).
 *
 * What it deliberately does not decide: whether a tool call is permitted. That is
 * `permission-gate.ts` — including the director's own grant, whose single tool id means a worker
 * tool call is refused by the same check as any other (S4 c).
 */

/** What a delegation answered: the accepted delegation with its record, or the refusal. */
export type DelegationOutcome =
  | {
      readonly ok: true
      readonly delegation: AcceptedDelegation
      readonly record: DelegationRecord
    }
  | { readonly ok: false; readonly refusal: DelegationRefusal }

/** What a completion answered: the accepted report with its record, or the refusal. */
export type CompletionOutcome =
  | {
      readonly ok: true
      readonly completion: WorkerCompletion
      readonly record: DelegationRecord
    }
  | { readonly ok: false; readonly refusal: CompletionRefusal }

export interface DelegationDeskOptions {
  /** The loaded team: the roster the harness checks every delegation against (S2). */
  readonly team: Team
  /** The one append-only log both decisions land in (§4 g). */
  readonly audit: AuditLog
}

/**
 * The director's delegate operation, and the completion path a worker's report takes.
 *
 * There is no exported "validate without recording": a delegation that was checked is recorded,
 * and a completion that was judged is recorded, refused or accepted. That is the §4 g rule, held
 * by the interface rather than remembered by each caller.
 */
export interface DelegationDesk {
  /** Reads, checks, narrows and records one delegation. A refusal starts nothing. */
  delegate(request: unknown): DelegationOutcome
  /** Reads, checks and records one completion report against the delegation it names. */
  complete(report: unknown): CompletionOutcome
  /** Every delegation the desk accepted, in acceptance order. */
  delegations(): readonly DelegationRecord[]
  /** One delegation by id, or `undefined` when it was never accepted. */
  delegation(id: string): DelegationRecord | undefined
}

/** The four outcomes S2 allows a worker to claim. */
const OUTCOMES = [
  "completed",
  "partial",
  "blocked",
  "failed",
] as const satisfies readonly WorkerOutcome[]

/**
 * The words that make a risk line contradict a `completed` claim.
 *
 * S2 says a completion "with a risk line that contradicts its outcome" is invalid but does not
 * name a grammar for it, and `risk` is a list of prose. So the rule is a closed, conservative
 * keyword set applied only to a `completed` claim: a risk that says the work was blocked, failed or
 * left undone is not a risk beside a completed delegation, it is a contradiction of it. A
 * non-`completed` outcome is never checked, because there "failed" is the expected word.
 */
const CONTRADICTING_RISK = [
  "blocked",
  "failed",
  "failure",
  "incomplete",
  "unfinished",
  "not done",
  "cannot",
  "could not",
  "did not",
]

/** Internal refusal: thrown by the request/report readers, converted to a result at the boundary. */
class DelegationRefusalError extends Error {
  // No parameter property: Node's strip-only type stripping refuses that syntax at load time.
  readonly refusal: DelegationRefusal

  constructor(refusal: DelegationRefusal) {
    super(refusal.message)
    this.refusal = refusal
  }
}

class CompletionRefusalError extends Error {
  // No parameter property: Node's strip-only type stripping refuses that syntax at load time.
  readonly refusal: CompletionRefusal

  constructor(refusal: CompletionRefusal) {
    super(refusal.message)
    this.refusal = refusal
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value
  Object.freeze(value)
  for (const entry of Object.values(value)) freezeDeep(entry)
  return value
}

function refuseDelegation(code: DelegationRefusal["code"], field: string, message: string): never {
  throw new DelegationRefusalError({ code, field, message })
}

/**
 * A completion refusal: the field comes first, so the message always names what was refused and the
 * report's own prose is never echoed (it is untrusted text, and a log may hold the refusal).
 */
function refuseCompletion(code: CompletionRefusal["code"], field: string, message: string): never {
  throw new CompletionRefusalError({ code, field, message: `${field} ${message}` })
}

/** The message every refusal carries: the field it names, then why it is refused. */
function naming(field: string, message: string): string {
  return `delegation ${field}: ${message}`
}

function readString(code: DelegationRefusal["code"], field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    refuseDelegation(code, field, naming(field, "is required"))
  }
  return value
}

function readStringList(field: string, value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    refuseDelegation("invalid_delegation", field, naming(field, "must be a list of strings"))
  }
  return value.map((entry: unknown) => {
    if (typeof entry !== "string" || entry.length === 0) {
      refuseDelegation("invalid_delegation", field, naming(field, "must be a list of strings"))
    }
    return entry
  })
}

/** The id a refusal can still be recorded under: whatever the request said, or nothing. */
function recordedId(value: unknown): string {
  return typeof value === "string" ? value : ""
}

/**
 * S2 (f): the acceptance criteria. A delegation without the command and the observation it should
 * produce is refused, because no later report could ever be judged against it.
 */
function readAcceptance(value: unknown): DelegationAcceptance {
  if (value === undefined || value === null) {
    refuseDelegation(
      "missing_acceptance_criteria",
      "acceptance",
      naming(
        "acceptance",
        "is required: a delegation names the command and the expected observation that show it done",
      ),
    )
  }
  if (!isRecord(value)) {
    refuseDelegation(
      "missing_acceptance_criteria",
      "acceptance",
      naming("acceptance", "must be an object carrying a command and an expected observation"),
    )
  }
  for (const field of ["command", "expectedObservation"] as const) {
    const entry = value[field]
    if (typeof entry !== "string" || entry.length === 0) {
      refuseDelegation(
        "missing_acceptance_criteria",
        `acceptance.${field}`,
        naming(`acceptance.${field}`, "is required: a delegation without it cannot show it done"),
      )
    }
  }
  return {
    command: value.command as string,
    expectedObservation: value.expectedObservation as string,
  }
}

/**
 * S2 (g): §8's budget, declared before the session starts. The two maxima are checked as the
 * session layer checks them, so a delegation cannot carry a budget no session could enforce.
 */
function readBudget(value: unknown): SessionBudget {
  if (value === undefined || value === null) {
    refuseDelegation(
      "missing_budget",
      "budget",
      naming("budget", "is required: a delegation declares its per-session cost and token budget"),
    )
  }
  if (!isRecord(value)) {
    refuseDelegation("missing_budget", "budget", naming("budget", "must be an object"))
  }
  for (const field of ["maxCostUsd", "maxTokens"] as const) {
    const entry = value[field]
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0) {
      refuseDelegation(
        "missing_budget",
        `budget.${field}`,
        naming(`budget.${field}`, "must be a declared non-negative finite maximum"),
      )
    }
  }
  return { maxCostUsd: value.maxCostUsd as number, maxTokens: value.maxTokens as number }
}

/**
 * What the request asked for, read off the raw request, so a refusal can record the ids even when
 * the rest of it is unusable.
 */
interface RequestIds {
  readonly delegationId: string
  readonly directorId: string
  readonly workerId: string
}

/**
 * S2 (b): every requested path must already be inside the worker's `scope`. The check uses the
 * permission gate's own path semantics, so a path that "rolls above the root with `..`" is outside
 * every scope here for the same reason it is outside every grant there (§3).
 */
function readPaths(worker: TeamWorker, value: unknown): readonly string[] {
  const paths = readStringList("paths", value)
  for (const [index, path] of paths.entries()) {
    if (grantsPath(worker.scope, path)) continue
    refuseDelegation(
      "path_outside_scope",
      `paths.${index}`,
      naming(`paths.${index}`, `is outside the scope of worker ${worker.id}`),
    )
  }
  return paths
}

/** S2 (c): a skill may be loaded only when the delegation asks for one the worker already holds. */
function readResolvedSkills(worker: TeamWorker, value: unknown): readonly WorkerSkillRef[] {
  const ids = readStringList("skills", value)
  return ids.map((id, index) => {
    const held = worker.skills.find((skill) => skill.id === id)
    if (held === undefined) {
      refuseDelegation(
        "skill_not_granted",
        `skills.${index}`,
        naming(`skills.${index}`, `is not a skill of worker ${worker.id}`),
      )
    }
    return { id: held.id, version: held.version, sha256: held.sha256 }
  })
}

/** S2 (d): a tool may be called only when the delegation asks for one the worker already holds. */
function readTools(worker: TeamWorker, value: unknown): readonly string[] {
  const tools = readStringList("tools", value)
  tools.forEach((tool, index) => {
    if (worker.tools.includes(tool)) return
    refuseDelegation(
      "tool_not_granted",
      `tools.${index}`,
      naming(`tools.${index}`, `is not a tool of worker ${worker.id}`),
    )
  })
  return tools
}

/** S2 (a), (e): the worker must exist, and it must not be the director itself. */
function readWorker(team: Team, ids: RequestIds): TeamWorker {
  if (ids.workerId === ids.directorId) {
    refuseDelegation(
      "self_delegation",
      "workerId",
      naming(
        "workerId",
        `is the director itself (${ids.directorId}); a director delegates, it does not delegate to itself`,
      ),
    )
  }
  const worker = team.worker(ids.workerId)
  if (worker === undefined) {
    refuseDelegation(
      "unknown_worker",
      "workerId",
      naming("workerId", `is not a worker in the team: ${ids.workerId}`),
    )
  }
  return worker
}

/**
 * Reads one delegation into the bounded thing a worker session would start from.
 *
 * The order of the checks is fixed and deliberate: identity first (a request that is not a
 * delegation, or does not name one, cannot be judged), then the self-addressed case — which has no
 * roster entry by definition, so it must not be reported as merely unknown — then the worker, then
 * the two things a delegation must carry, then what it asks the worker for.
 */
function readDelegation(team: Team, input: unknown): AcceptedDelegation {
  if (!isRecord(input)) {
    refuseDelegation("invalid_delegation", "request", naming("request", "must be an object"))
  }

  const ids: RequestIds = {
    delegationId: readString("invalid_delegation", "delegationId", input.delegationId),
    directorId: readString("invalid_delegation", "directorId", input.directorId),
    workerId: readString("invalid_delegation", "workerId", input.workerId),
  }
  const goal = readString("invalid_delegation", "goal", input.goal)

  const worker = readWorker(team, ids)
  const acceptance = readAcceptance(input.acceptance)
  const budget = readBudget(input.budget)
  const paths = readPaths(worker, input.paths)
  const skills = readResolvedSkills(worker, input.skills)
  const tools = readTools(worker, input.tools)

  return freezeDeep<AcceptedDelegation>({
    delegationId: ids.delegationId,
    directorId: ids.directorId,
    workerId: worker.id,
    goal,
    paths,
    skills,
    tools,
    acceptance,
    budget,
  })
}

/** S2's evidence entry: the command actually run, its exit code, and what it printed. */
function readEvidence(value: unknown): readonly CompletionEvidence[] {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) {
    refuseCompletion(
      "missing_evidence",
      "evidence",
      "is required: a completion carries the commands it actually ran",
    )
  }
  if (!Array.isArray(value)) {
    refuseCompletion("invalid_report", "evidence", "must be a list of evidence entries")
  }
  return value.map((entry: unknown, index: number) => {
    const at = `evidence.${index}`
    if (!isRecord(entry)) {
      refuseCompletion(
        "invalid_report",
        at,
        "must be an object with a command, an exit code and an output",
      )
    }
    for (const field of ["command", "exitCode", "output"] as const) {
      if (!Object.hasOwn(entry, field)) {
        refuseCompletion("invalid_report", `${at}.${field}`, "is required by an evidence entry")
      }
    }
    const command = entry.command
    if (typeof command !== "string" || command.length === 0) {
      refuseCompletion("invalid_report", `${at}.command`, "is required")
    }
    const exitCode = entry.exitCode
    if (typeof exitCode !== "number" || !Number.isInteger(exitCode)) {
      refuseCompletion(
        "invalid_report",
        `${at}.exitCode`,
        "must be the integer the command exited with",
      )
    }
    const output = entry.output
    if (typeof output !== "string") {
      refuseCompletion("invalid_report", `${at}.output`, "must be the text the command printed")
    }
    return { command, exitCode, output }
  })
}

/** S2: the report's `files`, each of which must be inside the delegation's own scope. */
function readFiles(delegation: AcceptedDelegation, value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    refuseCompletion("invalid_report", "files", "must be a list of repository-relative paths")
  }
  return value.map((entry: unknown, index: number) => {
    const at = `files.${index}`
    if (typeof entry !== "string" || entry.length === 0) {
      refuseCompletion("invalid_report", at, "must be a repository-relative path")
    }
    if (!grantsPath(delegation.paths, entry)) {
      refuseCompletion(
        "file_outside_scope",
        at,
        `is outside the scope of delegation ${delegation.delegationId}`,
      )
    }
    return entry
  })
}

/** S2's `risk`: prose the worker volunteers, checked only for contradicting a `completed` claim. */
function readRisk(outcome: WorkerOutcome, value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    refuseCompletion("invalid_report", "risk", "must be a list of strings")
  }
  return value.map((entry: unknown, index: number) => {
    const at = `risk.${index}`
    if (typeof entry !== "string" || entry.length === 0) {
      refuseCompletion("invalid_report", at, "must be a risk line")
    }
    if (outcome !== "completed") return entry
    const lowered = entry.toLowerCase()
    const contradicted = CONTRADICTING_RISK.some((marker) => lowered.includes(marker))
    if (contradicted) {
      refuseCompletion(
        "risk_contradicts_outcome",
        at,
        "reports a non-completion state while the outcome claims completed",
      )
    }
    return entry
  })
}

/** S2: a `completed` claim may not carry a non-zero exit code in the evidence it is built on. */
function checkEvidenceAgainstOutcome(
  outcome: WorkerOutcome,
  evidence: readonly CompletionEvidence[],
): void {
  if (outcome !== "completed") return
  evidence.forEach((entry, index) => {
    if (entry.exitCode === 0) return
    refuseCompletion(
      "failed_evidence",
      `evidence.${index}.exitCode`,
      `exited ${entry.exitCode} while the outcome claims completed`,
    )
  })
}

/** Reads one completion report into S2's four fields, refusing every way it is not a completion. */
function readCompletion(delegation: AcceptedDelegation, input: unknown): WorkerCompletion {
  if (!isRecord(input)) {
    refuseCompletion("invalid_report", "report", "must be an object with the four fields S2 names")
  }
  if (input.delegationId !== delegation.delegationId) {
    refuseCompletion(
      "unknown_delegation",
      "delegationId",
      `must be ${delegation.delegationId}, the delegation this worker was given`,
    )
  }
  if (input.workerId !== delegation.workerId) {
    refuseCompletion("worker_mismatch", "workerId", `must be ${delegation.workerId}`)
  }
  const outcome = input.outcome
  if (typeof outcome !== "string" || !(OUTCOMES as readonly string[]).includes(outcome)) {
    refuseCompletion("invalid_report", "outcome", `must be one of: ${OUTCOMES.join(", ")}`)
  }
  const claimed = outcome as WorkerOutcome
  const evidence = readEvidence(input.evidence)
  checkEvidenceAgainstOutcome(claimed, evidence)
  const files = readFiles(delegation, input.files)
  const risk = readRisk(claimed, input.risk)

  return freezeDeep<WorkerCompletion>({
    delegationId: delegation.delegationId,
    workerId: delegation.workerId,
    outcome: claimed,
    evidence,
    files,
    risk,
  })
}

/** The outcome word a report claimed, for the audit, or `unreported` when it could not be read. */
function reportedOutcome(value: unknown): WorkerOutcome | "unreported" {
  if (!isRecord(value)) return "unreported"
  const outcome = value.outcome
  return typeof outcome === "string" && (OUTCOMES as readonly string[]).includes(outcome)
    ? (outcome as WorkerOutcome)
    : "unreported"
}

export function createDelegationDesk(options: DelegationDeskOptions): DelegationDesk {
  const { team, audit } = options
  const accepted = new Map<string, DelegationRecord>()
  const order: string[] = []

  /** Records the one refusal, then hands it back. No session, no state, nothing started. */
  function refuse(
    input: Record<string, unknown> | undefined,
    ids: Partial<RequestIds>,
    refusal: DelegationRefusal,
  ): DelegationOutcome {
    audit.append({
      event: "delegation",
      delegationId: ids.delegationId ?? recordedId(input?.delegationId),
      directorId: ids.directorId ?? recordedId(input?.directorId),
      workerId: ids.workerId ?? recordedId(input?.workerId),
      result: "refused",
      reason: refusal.code,
      requestDigest: argumentsDigest(input ?? null),
    })
    return { ok: false, refusal }
  }

  /** Keeps the record for `id` at its current state, replacing the frozen snapshot. */
  function restate(
    delegation: AcceptedDelegation,
    state: DelegationRecord["state"],
    reason?: string,
  ) {
    const record: DelegationRecord = freezeDeep({
      delegation,
      state,
      ...(reason === undefined ? {} : { reason }),
    })
    accepted.set(delegation.delegationId, record)
    return record
  }

  return {
    delegate(request: unknown): DelegationOutcome {
      const input = isRecord(request) ? request : undefined
      const ids = {
        delegationId: recordedId(input?.delegationId),
        directorId: recordedId(input?.directorId),
        workerId: recordedId(input?.workerId),
      }

      let delegation: AcceptedDelegation
      try {
        delegation = readDelegation(team, request)
        if (accepted.has(delegation.delegationId)) {
          refuseDelegation(
            "invalid_delegation",
            "delegationId",
            naming("delegationId", "is already accepted: a delegation starts once"),
          )
        }
      } catch (error) {
        if (error instanceof DelegationRefusalError) {
          // The ids are known as far as the request carried them; the digest stands for the rest.
          const named = isRecord(request)
            ? {
                delegationId:
                  typeof request.delegationId === "string" ? request.delegationId : undefined,
                directorId: typeof request.directorId === "string" ? request.directorId : undefined,
                workerId: typeof request.workerId === "string" ? request.workerId : undefined,
              }
            : ids
          return refuse(input, named, error.refusal)
        }
        throw error
      }

      order.push(delegation.delegationId)
      const record = restate(delegation, "accepted")
      audit.append({
        event: "delegation",
        delegationId: delegation.delegationId,
        directorId: delegation.directorId,
        workerId: delegation.workerId,
        result: "accepted",
        reason: "accepted",
        requestDigest: argumentsDigest(request),
      })
      return { ok: true, delegation, record }
    },

    complete(report: unknown): CompletionOutcome {
      const input = isRecord(report) ? report : undefined
      const delegationId = recordedId(input?.delegationId)
      const workerId = recordedId(input?.workerId)

      /** Records the decision on one report, then hands the refusal back. */
      const refuseReport = (
        refusal: CompletionRefusal,
        record?: DelegationRecord,
      ): CompletionOutcome => {
        audit.append({
          event: "completion",
          delegationId,
          workerId,
          outcome: reportedOutcome(report),
          result: "refused",
          reason: refusal.code,
          reportDigest: argumentsDigest(report ?? null),
        })
        return { ok: false, refusal, ...(record === undefined ? {} : { record }) }
      }

      const current = accepted.get(delegationId)
      if (input === undefined) {
        return refuseReport({
          code: "invalid_report",
          field: "report",
          message: "report must be an object with the four fields S2 names",
        })
      }
      if (delegationId.length === 0 || current === undefined || current.state !== "accepted") {
        return refuseReport({
          code: "unknown_delegation",
          field: "delegationId",
          message: `delegationId is not an open delegation of this team: ${delegationId}`,
        })
      }

      try {
        const completion = readCompletion(current.delegation, report)
        // S2: only a `completed` claim is the delegation being done; anything else is reported
        // back to the parent as a failure, with the worker's own word as the reason.
        const state = completion.outcome === "completed" ? "completed" : "failed"
        const record = restate(
          current.delegation,
          state,
          state === "completed" ? undefined : completion.outcome,
        )
        audit.append({
          event: "completion",
          delegationId,
          workerId,
          outcome: completion.outcome,
          result: "accepted",
          reason: "accepted",
          reportDigest: argumentsDigest(report),
        })
        return { ok: true, completion, record }
      } catch (error) {
        if (!(error instanceof CompletionRefusalError)) throw error
        // S2: an invalid completion records the delegation as failed, with the reason, so the
        // parent session never treats it as done.
        const record = restate(current.delegation, "failed", error.refusal.code)
        return refuseReport(error.refusal, record)
      }
    },

    delegations(): readonly DelegationRecord[] {
      return Object.freeze(order.flatMap((id) => accepted.get(id) ?? []))
    },

    delegation(id: string): DelegationRecord | undefined {
      return accepted.get(id)
    },
  }
}
