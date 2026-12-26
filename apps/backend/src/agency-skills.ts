import type { SkillCatalogEntry, SkillRefusal } from "@aivora/contracts"
import catalog from "./agency-skills.json" with { type: "json" }
import type { AuditLog } from "./audit-log.ts"
import { isReverseDns, isSemver } from "./capability-manifest.ts"
import type { CapabilityRegistry } from "./capability-registry.ts"
import { normalizePath } from "./scope-paths.ts"
import { createSkillRegistry, type SkillRegistry } from "./skill-registry.ts"

/**
 * The agency's committed skills, as data (S3 a / T10).
 *
 * `agency-skills.json` names one markdown document per skill and nothing else — one per worker,
 * plus the director's own directive (S1). No digest, because
 * S3 b says the digest is computed by the harness and never read from the file it describes. The
 * digests live where a *pin* belongs — in the roster, `agency-team.json`'s `skills[].sha256` and
 * `director.directive.sha256` — so
 * the two artifacts answer two different questions: the catalog says which document a skill id is,
 * the roster says which bytes a worker or the director is allowed to load.
 *
 * That split is what makes a tampered document visible at load time: `register` measures whatever
 * is on disk now, and `verifyTeamSkills` compares that measurement against the roster's pin, so a
 * document that changed refuses the roster rather than reaching a session. A pin that disagrees with
 * a *re-registered* digest is not repaired by re-registering either: the roster is the grant, and a
 * changed skill is a new roster entry somebody has to write down.
 */

/** The committed catalog, as the parsed JSON (mirrors `AGENCY_TEAM` in `team-manifest.ts`). */
export const AGENCY_SKILL_CATALOG: unknown = catalog

/** The outcome of reading the catalog: the entries, or the refusal that names the bad field. */
export type SkillCatalogRead =
  | { readonly ok: true; readonly skills: readonly SkillCatalogEntry[] }
  | { readonly ok: false; readonly refusal: SkillRefusal }

/** Internal refusal: thrown by the field readers, converted to a result at the boundary. */
class CatalogRefusal extends Error {
  // No parameter property: Node's strip-only type stripping refuses that syntax at load time.
  readonly refusal: SkillRefusal

  constructor(refusal: SkillRefusal) {
    super(refusal.message)
    this.refusal = refusal
  }
}

function refuse(code: SkillRefusal["code"], field: string, id: string, message: string): never {
  throw new CatalogRefusal({ code, field, id, message })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readEntry(at: string, value: unknown): SkillCatalogEntry {
  if (!isRecord(value)) refuse("invalid_skill", at, "", `skill catalog ${at} must be an object`)
  const id = value.id
  if (typeof id !== "string" || !isReverseDns(id)) {
    refuse(
      "invalid_skill",
      `${at}.id`,
      typeof id === "string" ? id : "",
      `skill catalog ${at}.id is not reverse-DNS`,
    )
  }
  const version = value.version
  if (typeof version !== "string" || !isSemver(version)) {
    refuse("invalid_skill", `${at}.version`, id, `skill catalog ${at}.version is not semver`)
  }
  const document = value.document
  if (typeof document !== "string" || normalizePath(document) === undefined) {
    refuse(
      "unsafe_document_path",
      `${at}.document`,
      id,
      `skill catalog ${at}.document is not a repository-relative path inside the workspace root`,
    )
  }
  return { id, version, document }
}

/**
 * Reads and validates the committed skill catalog. Never throws for a malformed one: it refuses it,
 * naming the field, so a catalog that does not hold up registers no skill at all.
 */
export function readSkillCatalog(input: unknown): SkillCatalogRead {
  if (!isRecord(input) || !Array.isArray(input.skills)) {
    return {
      ok: false,
      refusal: {
        code: "invalid_skill",
        field: "skills",
        id: "",
        message: "skill catalog skills must be a list of skill entries",
      },
    }
  }
  try {
    const entries = input.skills.map((entry: unknown, index: number) =>
      readEntry(`skills.${index}`, entry),
    )
    if (entries.length === 0) {
      return {
        ok: false,
        refusal: {
          code: "invalid_skill",
          field: "skills",
          id: "",
          message: "skill catalog skills must name at least one skill",
        },
      }
    }
    return { ok: true, skills: Object.freeze(entries) }
  } catch (error) {
    if (error instanceof CatalogRefusal) return { ok: false, refusal: error.refusal }
    throw error
  }
}

export interface AgencySkillsOptions {
  /** Absolute workspace root the catalog's repository-relative documents resolve inside (§3). */
  readonly root: string
  /** The append-only audit every later load is recorded in (§7, as `skill.load`). */
  readonly audit: AuditLog
  /** §1's registry, when the skills are also to be declared as capabilities (S3 a). */
  readonly capabilities?: CapabilityRegistry
}

/** The outcome of loading the agency's skills: a registry holding all three, or the first refusal. */
export type AgencySkillsLoad =
  | { readonly ok: true; readonly skills: SkillRegistry }
  | { readonly ok: false; readonly refusal: SkillRefusal }

/**
 * Registers every committed skill, measuring each document as it goes.
 *
 * One refusal abandons the whole load: a team whose skills registered only in part cannot be
 * verified against the roster, and a half-registered catalog is exactly the runtime surprise S3 b's
 * verify-before-load rule exists to prevent.
 */
export async function loadAgencySkills(options: AgencySkillsOptions): Promise<AgencySkillsLoad> {
  const catalogRead = readSkillCatalog(AGENCY_SKILL_CATALOG)
  if (!catalogRead.ok) return { ok: false, refusal: catalogRead.refusal }

  const skills = createSkillRegistry(options)
  for (const entry of catalogRead.skills) {
    const registered = await skills.register(entry)
    if (!registered.ok) return { ok: false, refusal: registered.refusal }
  }
  return { ok: true, skills }
}
