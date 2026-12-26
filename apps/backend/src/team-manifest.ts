import path from "node:path"
import type {
  CapabilityPermissions,
  CapabilityRefusal,
  DirectorDefinition,
  LoadedSkillDocument,
  SkillRefusal,
  TeamRefusal,
  TeamSkillsOutcome,
  TeamWorker,
  ToolCallGrant,
  WorkerDomain,
  WorkerSkillRef,
} from "@aivora/contracts"
import roster from "./agency-team.json" with { type: "json" }
import {
  isReverseDns,
  isSemver,
  readCapabilityPermissions,
  SHA256_HEX,
} from "./capability-manifest.ts"
import type { CapabilityRegistry } from "./capability-registry.ts"
import { grantsPath, normalizePath } from "./scope-paths.ts"
import type { SkillRegistry } from "./skill-registry.ts"

/**
 * The team as a checked artifact (S2 / T8).
 *
 * `docs/HARNESS-CONTRACT.md` §1 describes installable capabilities; the agency-director spec's S2
 * describes the **workers** those capabilities are arranged into, and requires that arrangement to
 * be data "so the harness can check it". This file is that check: it reads the committed
 * `agency-team.json`, refuses it when any worker is malformed, duplicated, grants a capability that
 * is not registered, or names a scope that escapes the workspace root, and hands out a frozen team
 * only when all of it holds.
 *
 * Three decisions worth naming, because they are the reason this is not `capability-manifest.ts`:
 *
 *  - a worker entry is **not** a §1.1 manifest. It has no `version`, `integrity`, `platforms` or
 *    `updates`, because a worker is not installed or verified: it is a running arrangement of
 *    capabilities that already exist, named by id. That is why S2's check is "a capability that is
 *    not registered" and not "a manifest that is malformed",
 *  - a worker's `capabilities` **is** §1.2's permissions object, read by §1.2's own reader
 *    (`readCapabilityPermissions`) rather than a second implementation of the same rules,
 *  - `scope` and the two path permissions are compared with the same path semantics the permission
 *    gate uses (`scope-paths.ts`), so "inside the worker's scope" means here exactly what "inside
 *    the granted scope" means at a tool call.
 *
 * Every refusal names the dotted field of the artifact it came from — `workers.2.scope.0` — and
 * echoes no value of it: a refusal can be shown or logged without leaking a path or a secret name.
 */

/** The committed roster: three workers, and the director's grant, as repository data (S2). */
export const AGENCY_TEAM: unknown = roster

/** S1: the one agent a director session runs as. */
export const DIRECTOR_AGENT_ID = "aivora.director.agency"

/** S1: the one tool capability the director session is granted, and its one tool. */
export const DIRECTOR_CAPABILITY_ID = "aivora.director.delegate"

/** S2 `domain`: the closed enum of this milestone's worker domains. */
const DOMAINS = ["research", "writing", "review"] as const satisfies readonly WorkerDomain[]

/** S2's worker-entry table, in full: any other field is refused rather than carried. */
const WORKER_FIELDS: readonly string[] = [
  "id",
  "domain",
  "scope",
  "skills",
  "tools",
  "capabilities",
]

const DIRECTOR_FIELDS: readonly string[] = ["agentId", "capabilityId", "permissions", "directive"]
const SKILL_FIELDS: readonly string[] = ["id", "version", "sha256"]

/** The team a caller may consult, once every worker in it holds up. */
export interface Team {
  readonly director: DirectorDefinition
  /** Every worker, ordered by id so two loads of the same file agree. */
  readonly workers: readonly TeamWorker[]
  /** One worker by id, or `undefined` when the roster has no such worker. */
  worker(id: string): TeamWorker | undefined
}

export interface TeamLoadOptions {
  /** The registry every capability the roster names must already be in. */
  readonly capabilities: CapabilityRegistry
  /** Absolute workspace root the manifest's repository-relative scopes resolve inside (§3). */
  readonly root: string
}

/** The outcome of loading a team: the team, or the one refusal that stopped it. */
export type TeamLoad =
  | { readonly ok: true; readonly team: Team }
  | { readonly ok: false; readonly refusal: TeamRefusal }

/** The outcome of asking for the director's grant: what a session may hand the permission gate. */
export type DirectorGrantOutcome =
  | { readonly ok: true; readonly grant: ToolCallGrant }
  | { readonly ok: false; readonly refusal: TeamRefusal }

/** Internal refusal: thrown by the field readers, converted to a result at the boundary. */
class TeamRefusalError extends Error {
  // No parameter property: Node's strip-only type stripping refuses that syntax at load time.
  readonly refusal: TeamRefusal

  constructor(refusal: TeamRefusal) {
    super(refusal.message)
    this.refusal = refusal
  }
}

function refuse(code: TeamRefusal["code"], field: string, message: string): never {
  throw new TeamRefusalError({ code, field, message })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isDomain(value: string): value is WorkerDomain {
  return (DOMAINS as readonly string[]).includes(value)
}

function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value
  Object.freeze(value)
  for (const entry of Object.values(value)) freezeDeep(entry)
  return value
}

function requireString(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    refuse("invalid_worker", field, `team manifest ${field} is required`)
  }
  return value
}

function readStringList(field: string, value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    refuse("invalid_worker", field, `team manifest ${field} must be a list of non-empty strings`)
  }
  return value.map((entry: unknown) => {
    if (typeof entry !== "string" || entry.length === 0) {
      refuse("invalid_worker", field, `team manifest ${field} must be a list of non-empty strings`)
    }
    return entry
  })
}

/** The refusal of a §1.2 permission this worker declares, re-homed on the worker's own field. */
function rehomePermissionsRefusal(at: string, refusal: CapabilityRefusal): never {
  const prefix = "permissions."
  const field = refusal.field.startsWith(prefix)
    ? `${at}.${refusal.field.slice(prefix.length)}`
    : at
  refuse("invalid_worker", field, `team manifest ${field}: ${refusal.message}`)
}

/**
 * S2 `scope`: explicit repository-relative paths or globs, stored in the canonical form the
 * permission gate compares against.
 *
 * `**` is refused as `unsafe_scope` (§1.2's own rejection), and anything that is not a
 * repository-relative path inside `root` — absolute, drive-lettered, backslash-separated, or
 * climbing above the root with `..` — is refused as `scope_outside_root` (§3: nothing above the
 * granted roots).
 */
function readScope(at: string, value: unknown, root: string): readonly string[] {
  const entries = readStringList(at, value)
  if (entries.length === 0) {
    refuse("invalid_worker", at, `team manifest ${at} must name at least one path`)
  }
  return entries.map((entry, index) => {
    const field = `${at}.${index}`
    if (entry.includes("**")) {
      refuse("unsafe_scope", field, `team manifest ${field} rejects "**"`)
    }
    const normalized = normalizePath(entry)
    const resolved = path.resolve(root, entry)
    if (normalized === undefined || !resolved.startsWith(`${path.resolve(root)}${path.sep}`)) {
      refuse(
        "scope_outside_root",
        field,
        `team manifest ${field} is not inside the granted workspace root`,
      )
    }
    return normalized
  })
}

/**
 * One pinned skill ref, whoever holds it: a worker's `skills[]` entry, or the director's
 * `directive` (S1). `code` is the refusal the holder's own field deserves — a malformed worker
 * entry and a malformed director grant are refused by different codes, and neither is re-homed
 * into the other.
 */
function readSkillRef(
  code: TeamRefusal["code"],
  at: string,
  value: unknown,
  capabilities: CapabilityRegistry,
): WorkerSkillRef {
  if (!isRecord(value)) refuse(code, at, `team manifest ${at} is required`)
  for (const key of Object.keys(value)) {
    if (!SKILL_FIELDS.includes(key)) {
      refuse(code, `${at}.${key}`, `team manifest ${at}.${key} is not a skill field`)
    }
  }
  const id = requireString(`${at}.id`, value.id)
  if (!isReverseDns(id)) {
    refuse(code, `${at}.id`, `team manifest ${at}.id is not reverse-DNS`)
  }
  const version = requireString(`${at}.version`, value.version)
  if (!isSemver(version)) {
    refuse(code, `${at}.version`, `team manifest ${at}.version is not semver`)
  }
  const sha256 = requireString(`${at}.sha256`, value.sha256)
  if (!SHA256_HEX.test(sha256)) {
    refuse(
      code,
      `${at}.sha256`,
      `team manifest ${at}.sha256 must be a 64-character lowercase hex digest`,
    )
  }
  if (capabilities.get(id) === undefined) {
    refuse("unregistered_capability", `${at}.id`, `team manifest ${at}.id is not registered: ${id}`)
  }
  return { id, version, sha256 }
}

/** S2 `skills`: the pinned refs the worker may load, each id already registered as a capability. */
function readSkillRefs(
  at: string,
  value: unknown,
  capabilities: CapabilityRegistry,
): readonly WorkerSkillRef[] {
  if (!Array.isArray(value)) {
    refuse("invalid_worker", at, `team manifest ${at} must be a list of skill refs`)
  }
  return value.map((entry: unknown, index: number) =>
    readSkillRef("invalid_worker", `${at}.${index}`, entry, capabilities),
  )
}

/** S2 `tools`: the capability ids the worker may call, each already registered. */
function readTools(
  at: string,
  value: unknown,
  capabilities: CapabilityRegistry,
): readonly string[] {
  return readStringList(at, value).map((id, index) => {
    const field = `${at}.${index}`
    if (capabilities.get(id) === undefined) {
      refuse("unregistered_capability", field, `team manifest ${field} is not registered: ${id}`)
    }
    return id
  })
}

/**
 * S2 `capabilities`: §1.2's permission object, read by §1.2's reader, then bounded by the scope.
 *
 * The second half is what makes `scope` mean something: a worker whose declared write permission
 * named a path outside the surface it was bounded to would hold two contradictory grants, and the
 * narrower one must win before a delegation ever narrows it again.
 */
function readWorkerCapabilities(
  at: string,
  value: unknown,
  scope: readonly string[],
): CapabilityPermissions {
  if (!isRecord(value)) {
    refuse("invalid_worker", at, `team manifest ${at} is required`)
  }
  const read = readCapabilityPermissions(value)
  if (!read.ok) rehomePermissionsRefusal(at, read.refusal)

  for (const permission of ["fs.read", "fs.write"] as const) {
    for (const entry of read.permissions[permission] ?? []) {
      if (grantsPath(scope, entry)) continue
      refuse(
        "invalid_worker",
        `${at}.${permission}`,
        `team manifest ${at}.${permission} names a path outside the worker's scope`,
      )
    }
  }
  return read.permissions
}

function readWorker(at: string, value: unknown, options: TeamLoadOptions): TeamWorker {
  if (!isRecord(value)) refuse("invalid_worker", at, `team manifest ${at} is required`)

  // S2's table is the whole entry: a field it does not declare is refused rather than carried.
  for (const key of Object.keys(value)) {
    if (!WORKER_FIELDS.includes(key)) {
      refuse("invalid_worker", `${at}.${key}`, `team manifest ${at}.${key} is not a worker field`)
    }
  }

  const id = requireString(`${at}.id`, value.id)
  if (!isReverseDns(id)) {
    refuse("invalid_worker", `${at}.id`, `team manifest ${at}.id is not reverse-DNS`)
  }

  const domain = requireString(`${at}.domain`, value.domain)
  if (!isDomain(domain)) {
    refuse(
      "invalid_worker",
      `${at}.domain`,
      `team manifest ${at}.domain is not one of: ${DOMAINS.join(", ")}`,
    )
  }

  const scope = readScope(`${at}.scope`, value.scope, options.root)
  const skills = readSkillRefs(`${at}.skills`, value.skills, options.capabilities)
  const tools = readTools(`${at}.tools`, value.tools, options.capabilities)
  const capabilities = readWorkerCapabilities(`${at}.capabilities`, value.capabilities, scope)

  return { id, domain, scope, skills, tools, capabilities }
}

/**
 * S1's director, read as the grant fact it is: exactly the one delegation capability, no §1.2
 * permission at all, and one pinned directive document to run on. A manifest that would widen it is
 * refused here rather than trusted to a prompt — "full delegation" is not a sentence the model is
 * asked to believe.
 */
function readDirector(value: unknown, options: TeamLoadOptions): DirectorDefinition {
  const at = "director"
  if (!isRecord(value)) refuse("invalid_team", at, `team manifest ${at} is required`)

  for (const key of Object.keys(value)) {
    if (!DIRECTOR_FIELDS.includes(key)) {
      refuse(
        "invalid_director_grant",
        `${at}.${key}`,
        `team manifest ${at}.${key} is not a director field`,
      )
    }
  }

  const agentId = requireString(`${at}.agentId`, value.agentId)
  if (!isReverseDns(agentId)) {
    refuse(
      "invalid_director_grant",
      `${at}.agentId`,
      `team manifest ${at}.agentId is not reverse-DNS`,
    )
  }

  const capabilityId = requireString(`${at}.capabilityId`, value.capabilityId)
  if (capabilityId !== DIRECTOR_CAPABILITY_ID) {
    refuse(
      "invalid_director_grant",
      `${at}.capabilityId`,
      `team manifest ${at}.capabilityId must be ${DIRECTOR_CAPABILITY_ID}`,
    )
  }
  if (options.capabilities.get(capabilityId) === undefined) {
    refuse(
      "unregistered_capability",
      `${at}.capabilityId`,
      `team manifest ${at}.capabilityId is not registered: ${capabilityId}`,
    )
  }

  const read = readCapabilityPermissions(value.permissions)
  if (!read.ok) {
    refuse(
      "invalid_director_grant",
      `${at}.${read.refusal.field.replace(/^permissions\./, "")}`,
      `team manifest ${at}.permissions: ${read.refusal.message}`,
    )
  }
  if (Object.keys(read.permissions).length > 0) {
    refuse(
      "invalid_director_grant",
      `${at}.permissions`,
      `team manifest ${at}.permissions must be empty: the director holds exactly one tool and no permission`,
    )
  }

  // S1/S3 b: the instructions are a pinned document, refused here when it is not a registration.
  const directive = readSkillRef(
    "invalid_director_grant",
    `${at}.directive`,
    value.directive,
    options.capabilities,
  )

  return { agentId, capabilityId, permissions: read.permissions, directive }
}

function buildTeam(source: Record<string, unknown>, options: TeamLoadOptions): Team {
  const director = readDirector(source.director, options)

  const listed = source.workers
  if (!Array.isArray(listed) || listed.length === 0) {
    refuse("invalid_team", "workers", "team manifest workers must name at least one worker")
  }

  const byId = new Map<string, TeamWorker>()
  for (const [index, entry] of listed.entries()) {
    const at = `workers.${index}`
    const worker = readWorker(at, entry, options)
    if (byId.has(worker.id)) {
      refuse(
        "duplicate_worker",
        `${at}.id`,
        `team manifest ${at}.id is already registered: ${worker.id}`,
      )
    }
    byId.set(worker.id, worker)
  }

  const workers = [...byId.values()]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((worker) => freezeDeep(worker))

  return Object.freeze({
    director: freezeDeep(director),
    workers: Object.freeze(workers),
    worker: (id: string) => byId.get(id),
  })
}

/**
 * Reads and verifies one team manifest. Never throws for a malformed one: it refuses it, naming
 * the field, and stores nothing — so an accepted team is a team every worker in it holds up.
 */
export function readTeamManifest(input: unknown, options: TeamLoadOptions): TeamLoad {
  if (!isRecord(input)) {
    return {
      ok: false,
      refusal: {
        code: "invalid_team",
        field: "manifest",
        message: "team manifest must be an object",
      },
    }
  }
  try {
    return { ok: true, team: buildTeam(input, options) }
  } catch (error) {
    if (error instanceof TeamRefusalError) return { ok: false, refusal: error.refusal }
    throw error
  }
}

/**
 * Loads the committed roster (`apps/backend/src/agency-team.json`) and verifies it.
 *
 * Adding a worker is a data change plus this verification run (S2); it is never an edit to a
 * prompt. A roster that names a capability the registry does not hold is refused rather than
 * partially loaded, because a team that does not hold up must not be able to delegate anything.
 *
 * This is the roster's **shape**: `loadAgencyTeamVerified` adds S3 b's check of the document behind
 * every `skills[].sha256` pin, and is the load a backend performs before it accepts a delegation.
 */
export function loadAgencyTeam(options: TeamLoadOptions): TeamLoad {
  return readTeamManifest(AGENCY_TEAM, options)
}

/**
 * The outcome of the verified load: the team with the documents it may load, or where it stopped.
 *
 * `stage` says which of the two checks refused it — the roster's own shape (`manifest`) or the
 * document behind one of its pins (`skill`) — because the two have different fixes: a manifest field
 * and a file on disk.
 */
export type AgencyTeamLoad =
  | {
      readonly ok: true
      readonly team: Team
      readonly documents: readonly LoadedSkillDocument[]
    }
  | { readonly ok: false; readonly stage: "manifest"; readonly refusal: TeamRefusal }
  | { readonly ok: false; readonly stage: "skill"; readonly refusal: SkillRefusal }

/**
 * S3 b, at roster level: every skill a worker is pinned to, verified against the document it names.
 *
 * The pin is the expectation, so a document that no longer hashes to the roster's `sha256` refuses
 * here — before any delegation, any session or any context — instead of surprising a worker at load
 * time. The refusal is the skill's own (§3 c's `digest_mismatch` with both digests), re-homed on the
 * roster field that has to be fixed: `workers.<i>.skills.<j>.sha256`.
 */
export async function verifyTeamSkills(
  team: Team,
  skills: SkillRegistry,
): Promise<TeamSkillsOutcome> {
  const documents: LoadedSkillDocument[] = []
  for (const [workerIndex, worker] of team.workers.entries()) {
    for (const [skillIndex, pin] of worker.skills.entries()) {
      const loaded = await skills.load(pin)
      if (loaded.ok) {
        documents.push(loaded.document)
        continue
      }
      const at = `workers.${workerIndex}.skills.${skillIndex}.${loaded.refusal.field}`
      return {
        ok: false,
        refusal: {
          ...loaded.refusal,
          field: at,
          message: `team manifest ${at}: ${loaded.refusal.message}`,
        },
      }
    }
  }
  return { ok: true, documents: Object.freeze(documents) }
}

/**
 * The load a backend performs before it accepts a delegation: the roster's shape, then S3 b's
 * document verification for every pin in it.
 *
 * `loadAgencyTeam` answers the first half alone — it is what a caller that only needs the roster
 * (a listing, a grant lookup) reads. This is the whole load, and it is the one that makes a tampered
 * document a load-time refusal rather than a runtime surprise.
 */
export async function loadAgencyTeamVerified(
  options: TeamLoadOptions & { readonly skills: SkillRegistry },
): Promise<AgencyTeamLoad> {
  const load = loadAgencyTeam(options)
  if (!load.ok) return { ok: false, stage: "manifest", refusal: load.refusal }

  const verified = await verifyTeamSkills(load.team, options.skills)
  if (!verified.ok) return { ok: false, stage: "skill", refusal: verified.refusal }

  return { ok: true, team: load.team, documents: verified.documents }
}

/**
 * The grant a director session is handed, or the refusal that says why it cannot have one.
 *
 * The grant is S1's, not the model's: one tool id — the delegation capability — and the registered
 * capability's own (empty) permissions. The registered manifest is checked against that fact here,
 * so a director capability that had grown a permission or changed kind is refused instead of
 * quietly becoming a wider session. What the gate then does with this grant is
 * `permission-gate.ts`'s decision (S4 c): a worker tool is not in `tools`, so it is refused.
 */
export function directorGrant(team: Team, capabilities: CapabilityRegistry): DirectorGrantOutcome {
  const { capabilityId, agentId } = team.director
  const registered = capabilities.get(capabilityId)
  if (registered === undefined) {
    return {
      ok: false,
      refusal: {
        code: "invalid_director_grant",
        field: "director.capabilityId",
        message: `the director capability is not registered: ${capabilityId}`,
      },
    }
  }
  if (registered.manifest.kind !== "tool") {
    return {
      ok: false,
      refusal: {
        code: "invalid_director_grant",
        field: "capability.kind",
        message: `the director capability must be kind tool, not ${registered.manifest.kind}`,
      },
    }
  }
  if (Object.keys(registered.manifest.permissions).length > 0) {
    return {
      ok: false,
      refusal: {
        code: "invalid_director_grant",
        field: "capability.permissions",
        message: `the director capability must hold no permission, and session ${agentId} may not be granted a wider one`,
      },
    }
  }

  return Object.freeze({
    ok: true as const,
    grant: Object.freeze({ capability: registered, tools: Object.freeze([capabilityId]) }),
  })
}
