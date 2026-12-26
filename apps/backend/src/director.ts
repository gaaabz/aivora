import type {
  AcceptedDelegation,
  LoadedSkillDocument,
  SessionBudget,
  SessionRefusal,
  SkillLoad,
  SkillRefusal,
  TeamRefusal,
  ToolCallGrant,
  ToolCallRequest,
} from "@aivora/contracts"
import type { AcpTransport } from "./acp-transport.ts"
import { type AgentSession, startAgentSession } from "./agent-session.ts"
import type { AuditLog } from "./audit-log.ts"
import type { CapabilityRegistry } from "./capability-registry.ts"
import type { DelegationDesk, DelegationOutcome } from "./delegation.ts"
import { runToolCall, type ToolCallOutcome } from "./permission-gate.ts"
import type { SkillRegistry } from "./skill-registry.ts"
import { type DirectorGrantOutcome, directorGrant, type Team } from "./team-manifest.ts"

/**
 * The director as a harness fact (S1 / S7 A1 / T13).
 *
 * S1 describes one agent whose only work is to think, decompose and delegate, and it insists that
 * "full delegation" is a **grant fact, not a prompt sentence**. The roster already records the
 * grant (`agency-team.json`'s `director`) and `team-manifest.ts` already refuses a roster that
 * widens it; this file is what a backend does with that grant:
 *
 *  - `grant()` hands out the one tool capability and nothing else — a director cannot exist
 *    without it, so `createDirector` refuses to build one whose capability has grown a permission
 *    or changed kind, instead of quietly running a wider session,
 *  - `directive()` loads S1's committed instructions through the skill registry, re-measured
 *    against the roster's `director.directive.sha256` **before every load** (S3 b): a tampered
 *    directive is refused with `digest_mismatch` and never followed (S3 c),
 *  - `session()` starts the director's own ACP session (contract §2) with exactly that one grant,
 *    and refuses to start it when the directive does not verify — a director with no instructions
 *    has nothing to run on,
 *  - `call()` is the harness side of **every** tool call a director session makes (S4 c): it goes
 *    through `permission-gate.ts` with the director's grant, so an `fs.*`, `net.hosts`,
 *    `process.spawn`, `secrets`, `ui` target or a worker's tool is refused with the contract's 403
 *    and recorded as `denied`, while the one permitted call is a delegation.
 *
 * ## Delegating is the only way work starts
 *
 * The permitted call's dispatch is T9's desk and nothing else: the desk validates the delegation
 * against the roster, records it, and only an **accepted** delegation reaches the worker-session
 * seam. A refused delegation therefore starts no worker session structurally — the call that would
 * start one is not on the path — rather than because a caller remembered to check.
 *
 * ## What this deliberately does not do
 *
 * It does not read tool calls out of the ACP event stream. §2 makes the stream verbatim data the
 * harness does not interpret, and routing a model's `tool_call` update into `call()` is the live
 * adapter's job — the part of T15 that is blocked on M4 in `docs/ELECTRON-MIGRATION.md`. What is
 * provable today, without a live agent, is this whole path: `apps/backend/test/director.test.ts`
 * drives it beside the scripted peer, which emits exactly the plan and the two calls a live model
 * might emit.
 */

/** Starts the worker session an accepted delegation asks for. M4's adapter supplies the live one. */
export type WorkerStarter = (delegation: AcceptedDelegation) => void | Promise<void>

export interface DirectorOptions {
  /** The loaded team: the roster that already records this director's grant (S2). */
  readonly team: Team
  /** §1's registry, holding the one capability the grant exposes. */
  readonly capabilities: CapabilityRegistry
  /** The skill registry the committed directive is loaded through (S1, S3 a). */
  readonly skills: SkillRegistry
  /** The one append-only log: tool calls, the delegation, and the session's own records (§7). */
  readonly audit: AuditLog
  /** T9's desk: the only thing a permitted director call can dispatch to. */
  readonly desk: DelegationDesk
  /**
   * Where an accepted delegation starts its worker session. Absent, no worker session starts —
   * which is exactly today's state until M4 lands: the delegation is recorded, and the live adapter
   * that would run the worker does not exist yet.
   */
  readonly startWorker?: WorkerStarter
}

/** What a caller starts a director session with: contract §2's transport and §8's budget. */
export interface DirectorSessionOptions {
  /** The peer, already speaking ACP. The session owns ending it, never starting it. */
  readonly transport: AcpTransport
  /** §7 `session.start`'s adapter: which driver reached the agent. */
  readonly adapter: string
  /** §8: the director's own per-session cost and token budget, declared before the session. */
  readonly budget: SessionBudget
  /** The workspace root handed to `session/new` (§3: nothing above the granted roots). */
  readonly cwd?: string
  readonly lifecycleTimeoutMs?: number
  readonly cancelTimeoutMs?: number
  readonly terminateGraceMs?: number
}

/**
 * The three ways a director session can fail to exist, kept as `stage` rather than as three
 * differently-shaped unions: the grant is the roster's, the directive is the document's, and the
 * session is the peer's — three different fixes for whoever reads the refusal.
 */
export type DirectorSessionStart =
  | {
      readonly ok: true
      /** The one-tool grant the session runs under (§3). */
      readonly grant: ToolCallGrant
      /** The instructions this session runs on, verified for this start (S3 b). */
      readonly directive: LoadedSkillDocument
      readonly session: AgentSession
    }
  | { readonly ok: false; readonly stage: "directive"; readonly refusal: SkillRefusal }
  | { readonly ok: false; readonly stage: "session"; readonly refusal: SessionRefusal }

/** A director, or the refusal that says why this backend may not have one. */
export type DirectorCreation =
  | { readonly ok: true; readonly director: Director }
  | { readonly ok: false; readonly refusal: TeamRefusal }

/** What a director is, once it exists: one grant, one directive, one session, one tool. */
export interface Director {
  /** The agent id this director runs as, e.g. `aivora.director.agency` (S1). */
  readonly agentId: string
  /** S1/S3 b: the committed instructions, re-measured against the roster's pin on every load. */
  directive(): Promise<SkillLoad>
  /** S1: the one tool capability and no permission. Never widened, never a second tool. */
  grant(): DirectorGrantOutcome
  /** Contract §2: the director's own ACP session, granted exactly its one tool. */
  session(options: DirectorSessionOptions): Promise<DirectorSessionStart>
  /**
   * S4 c: the harness side of one tool call. Permitted only inside the director's grant, and the
   * only permitted call is a delegation to T9's desk.
   */
  call(call: ToolCallRequest): Promise<ToolCallOutcome<DelegationOutcome>>
}

/**
 * Builds the director over a loaded team.
 *
 * The grant is resolved here, once, and a refusal is final: a director whose capability has widened
 * is not created at all, so no later call can run under a session that is not S1's.
 */
export function createDirector(options: DirectorOptions): DirectorCreation {
  const { team, capabilities, skills, audit, desk, startWorker } = options
  const granted = directorGrant(team, capabilities)
  if (!granted.ok) return { ok: false, refusal: granted.refusal }

  const grant = granted.grant
  const { agentId, directive: pin } = team.director

  /**
   * S3 b's "verified before every load", with the roster's pin as the expectation: the registry
   * measures whatever is on disk now, and a document that changed refuses with both digests (S3 c)
   * instead of being followed.
   */
  const loadDirective = (): Promise<SkillLoad> =>
    skills.load({ id: pin.id, version: pin.version, sha256: pin.sha256 })

  return {
    ok: true,
    director: Object.freeze({
      agentId,

      directive: loadDirective,

      grant: () => granted,

      async session(start: DirectorSessionOptions): Promise<DirectorSessionStart> {
        // No verified instructions, no session: the director would have nothing to run on.
        const directive = await loadDirective()
        if (!directive.ok) {
          return { ok: false, stage: "directive", refusal: directive.refusal }
        }

        const opened = await startAgentSession({
          audit,
          transport: start.transport,
          agentId,
          adapter: start.adapter,
          // §7 `grants`, and §3: the capability ids this session was granted — exactly one.
          grants: [...grant.tools],
          budget: start.budget,
          ...(start.cwd === undefined ? {} : { cwd: start.cwd }),
          ...(start.lifecycleTimeoutMs === undefined
            ? {}
            : { lifecycleTimeoutMs: start.lifecycleTimeoutMs }),
          ...(start.cancelTimeoutMs === undefined
            ? {}
            : { cancelTimeoutMs: start.cancelTimeoutMs }),
          ...(start.terminateGraceMs === undefined
            ? {}
            : { terminateGraceMs: start.terminateGraceMs }),
        })
        if (!opened.ok) return { ok: false, stage: "session", refusal: opened.refusal }

        return { ok: true, grant, directive: directive.document, session: opened.session }
      },

      async call(call: ToolCallRequest): Promise<ToolCallOutcome<DelegationOutcome>> {
        // The gate decides first, records either way, and dispatches only when permitted — so the
        // dispatch below is reachable only for the grant's one tool (a worker's tool is refused as
        // `missing: "tools"` before this line).
        return runToolCall({
          audit,
          grant,
          call,
          dispatch: async (permitted: ToolCallRequest): Promise<DelegationOutcome> => {
            const outcome = desk.delegate(permitted.arguments)
            // S2: only an accepted delegation starts work; a refused one has already been recorded
            // and is never handed to the worker-session seam.
            if (outcome.ok) await startWorker?.(outcome.delegation)
            return outcome
          },
        })
      },
    }),
  }
}
