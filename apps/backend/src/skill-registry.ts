import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import type {
  LoadedSkillDocument,
  RegisteredSkill,
  SkillLoad,
  SkillRefusal,
  SkillRegistration,
} from "@aivora/contracts"
import type { AuditLog } from "./audit-log.ts"
import { isReverseDns, isSemver, SHA256_HEX } from "./capability-manifest.ts"
import type { CapabilityRegistry } from "./capability-registry.ts"
import { normalizePath } from "./scope-paths.ts"

/**
 * Skills as documents plus a declared capability, loaded on demand (S3 / T10).
 *
 * `docs/HARNESS-CONTRACT.md` §1 already fixes what a `skill` capability is and how its manifest
 * reads; this file adds the three things S3 requires on top of that, and nothing else:
 *
 *  - **Registration** declares the skill in the same registry as any other capability (kind
 *    `skill`, runtime `none`) and reads the document's bytes once to fix the version it can be
 *    loaded at. No object the caller passes survives, and no digest the caller passes is used.
 *  - **The digest** is `sha256` over the document file's exact bytes, computed here, never read
 *    from the file and never trusted from the caller (S3 b). The registry holds that value as the
 *    expectation every load is compared against.
 *  - **Verification before every load.** A load re-reads the document and re-measures it, because a
 *    file on disk can change between two sessions. A document whose bytes no longer hash to the
 *    registered digest is refused with `digest_mismatch` (S3 c), the capability's lifecycle records
 *    `failed` with that reason, the refusal names the id and both digests, and **no document is
 *    returned** — the refusal arm of `SkillLoad` has no text to hand a session, so the "never
 *    silently skipped and never substituted by earlier bytes" rule is structural rather than a
 *    promise.
 *
 * Three deliberate limits, recorded because they are choices:
 *
 *  - a load is not a lifecycle transition. S3 a says a skill reaches `installed` only through
 *    §1.3's lifecycle including the explicit per-device `enabled` action, and this unit takes no
 *    part in that: it registers, measures and refuses. What §1.3 demands of a *failure* is
 *    recorded, because S3 c names it,
 *  - one document is one version. Registering the same id twice is a refusal rather than an
 *    overwrite, because §1.1 makes a published version immutable and the registration is what a
 *    load's expectation comes from,
 *  - a refusal never echoes the document's text. A skill's markdown is untrusted content (§3), so
 *    the refusal carries the digests that make it legible and the audit carries the digest it
 *    verified — never the bytes.
 */

/** A local skill's publisher: the harness itself, because the digest here is the whole evidence. */
const DEFAULT_PUBLISHER = "aivora.harness.local"

/** §1.1 `minHarnessVersion`: the version whose skill rules (this file) the document relies on. */
const MIN_HARNESS_VERSION = "0.1.0"

/** §1.1 `updates`: a skill committed to the repository is pinned; it never updates itself. */
const UPDATES = Object.freeze({ channel: "pinned" as const, feedId: "aivora.feed.local" })

/**
 * §9's platform table, for data. A markdown document is not built per platform, so the declaration
 * names the one artifact honestly instead of listing platforms it was never built for. Nothing
 * verifies a skill through `capability-verification.ts`: a skill's evidence is S3 b's digest, taken
 * here, not a publisher signature over a platform artifact.
 */
const DATA_PLATFORM = "any"

export interface SkillRegistryOptions {
  /** Absolute root the documents live inside. No document is ever read above it (§3). */
  readonly root: string
  /** The append-only audit every load is recorded in (§7, as `skill.load`). */
  readonly audit: AuditLog
  /** §1's registry, so the skill is declared in the same registry as any other capability (S3 a). */
  readonly capabilities?: CapabilityRegistry
  /** §1.1 `integrity.publisher` for a local skill. Defaults to the harness. */
  readonly publisher?: string
}

export interface SkillRegistry {
  /** Measures one document and declares it. A refusal stores nothing. */
  register(input: unknown): Promise<SkillRegistration>
  /** Re-measures one document against what it was registered with, then hands it over or refuses. */
  load(input: unknown): Promise<SkillLoad>
  /** Every registered skill, ordered by `id`, so two listings of the same set agree. */
  list(): readonly RegisteredSkill[]
  /** One registered skill by id, or `undefined` when no such id was registered. */
  get(id: string): RegisteredSkill | undefined
}

/** Internal refusal: thrown by the field readers, converted to a result at the boundary. */
class SkillRefusalError extends Error {
  // No parameter property: Node's strip-only type stripping refuses that syntax at load time.
  readonly refusal: SkillRefusal

  constructor(refusal: SkillRefusal) {
    super(refusal.message)
    this.refusal = refusal
  }
}

function refuse(code: SkillRefusal["code"], field: string, id: string, message: string): never {
  throw new SkillRefusalError({ code, field, id, message })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function isNotFound(error: unknown): boolean {
  const code = (error as { readonly code?: unknown }).code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** The file's bytes, or `undefined` when nothing is there; any other read error is real. */
async function readBytes(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file)
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  }
}

/**
 * The absolute path of a document, or `undefined` when it does not stay inside the root.
 *
 * The same path semantics every other grant uses (`scope-paths.ts`): a document is a
 * repository-relative path, an absolute one or one climbing above the root with `..` is refused
 * rather than normalised into something inside (§3: nothing above the granted roots).
 */
function documentPath(root: string, document: string): string | undefined {
  if (normalizePath(document) === undefined) return undefined
  const base = path.resolve(root)
  const resolved = path.resolve(base, document)
  if (!resolved.startsWith(`${base}${path.sep}`)) return undefined
  return resolved
}

/** §1.1 `id` and `version`, read with the same rules a capability manifest uses. */
function readId(input: Record<string, unknown>): string {
  const id = input.id
  if (typeof id !== "string" || id.length === 0) {
    refuse("invalid_skill", "id", "", "skill id is required")
  }
  if (!isReverseDns(id)) refuse("invalid_skill", "id", id, "skill id is not reverse-DNS")
  return id
}

function readVersion(input: Record<string, unknown>, id: string): string {
  const version = input.version
  if (typeof version !== "string" || version.length === 0) {
    refuse("invalid_skill", "version", id, "skill version is required")
  }
  if (!isSemver(version)) refuse("invalid_skill", "version", id, "skill version is not semver")
  return version
}

/**
 * The §1.1 manifest a registered skill is declared with: the document is the artifact, the
 * measured digest is the integrity, and the declared permission is the one a document needs to
 * enter a context at all (§1.2 `agent.context`, bounded to the document's own size).
 */
function skillManifest(skill: RegisteredSkill, publisher: string): Record<string, unknown> {
  const integrity = { sha256: skill.sha256, publisher }
  return {
    id: skill.id,
    version: skill.version,
    kind: "skill",
    runtime: "none",
    entrypoint: skill.document,
    permissions: { "agent.context": { maxBytes: skill.bytes } },
    integrity,
    minHarnessVersion: MIN_HARNESS_VERSION,
    platforms: { [DATA_PLATFORM]: { artifact: skill.document, integrity } },
    updates: UPDATES,
  }
}

/** §7 `skill.load`, in the shape the append-only log accepts: the digest, never the document. */
function recordLoad(
  audit: AuditLog,
  skill: { readonly id: string; readonly version: string },
  sha256: string,
  outcome: {
    readonly result: "loaded" | "refused"
    readonly reason: "verified" | SkillRefusal["code"]
  },
): void {
  audit.append({
    event: "skill.load",
    id: skill.id,
    version: skill.version,
    sha256,
    result: outcome.result,
    reason: outcome.reason,
  })
}

export function createSkillRegistry(options: SkillRegistryOptions): SkillRegistry {
  const { root, audit } = options
  const publisher = options.publisher ?? DEFAULT_PUBLISHER
  const capabilities = options.capabilities
  const registered = new Map<string, RegisteredSkill>()

  /**
   * The audit record for a refused load, plus the §1.3 transition a `digest_mismatch` causes (S3 c).
   * The transition is recorded only when the state actually moved, so repeated refused loads of the
   * same broken file do not write the same transition over and over.
   */
  function auditFailure(skill: RegisteredSkill, refusal: SkillRefusal): SkillLoad {
    recordLoad(audit, skill, refusal.expectedSha256 ?? skill.sha256, {
      result: "refused",
      reason: refusal.code,
    })
    if (refusal.code !== "digest_mismatch" || capabilities === undefined) {
      return { ok: false, refusal, transition: undefined }
    }
    const current = capabilities.get(skill.id)
    if (current === undefined || current.state === "failed") {
      return { ok: false, refusal, transition: undefined }
    }
    const moved = capabilities.transition(skill.id, {
      to: "failed",
      actor: "harness",
      reason: "digest_mismatch",
    })
    if (!moved.ok) return { ok: false, refusal, transition: moved.transition }
    audit.append({ event: "capability.transition", ...moved.transition })
    return { ok: false, refusal, transition: moved.transition }
  }

  async function register(input: unknown): Promise<SkillRegistration> {
    try {
      const source = isRecord(input) ? input : undefined
      if (source === undefined) {
        refuse("invalid_skill", "skill", "", "skill registration must be an object")
      }
      const id = readId(source)
      const version = readVersion(source, id)

      const document = source.document
      if (typeof document !== "string" || document.length === 0) {
        refuse("invalid_skill", "document", id, "skill registration document is required")
      }
      const normalized = normalizePath(document)
      const file = documentPath(root, document)
      if (normalized === undefined || file === undefined) {
        refuse(
          "unsafe_document_path",
          "document",
          id,
          "skill document is not a repository-relative path inside the granted root",
        )
      }

      if (registered.has(id)) {
        refuse("duplicate_skill", "id", id, `skill id is already registered: ${id}`)
      }

      const bytes = await readBytes(file)
      if (bytes === undefined) {
        refuse("missing_document", "document", id, "skill document is not on disk")
      }

      const skill: RegisteredSkill = Object.freeze({
        id,
        version,
        sha256: sha256Of(bytes),
        document: normalized,
        bytes: bytes.length,
      })

      // S3 a: the same registry as any other capability, with §1.1's own reader doing the check.
      if (capabilities !== undefined) {
        const declared = capabilities.register(skillManifest(skill, publisher))
        if (!declared.ok) {
          const duplicate = declared.refusal.code === "duplicate_capability"
          refuse(
            duplicate ? "duplicate_skill" : "invalid_skill",
            declared.refusal.field,
            id,
            declared.refusal.message,
          )
        }
      }

      registered.set(id, skill)
      return { ok: true, skill }
    } catch (error) {
      if (error instanceof SkillRefusalError) return { ok: false, refusal: error.refusal }
      throw error
    }
  }

  async function load(input: unknown): Promise<SkillLoad> {
    try {
      const source = isRecord(input) ? input : undefined
      if (source === undefined) {
        refuse("invalid_skill", "skill", "", "skill load must be an object")
      }
      const id = readId(source)

      // Nothing is registered under an unknown id, so there is no digest to name and nothing to
      // record: the refusal is the whole answer, and it names the id (§4's unknown-capability rule).
      const skill = registered.get(id)
      if (skill === undefined) {
        return {
          ok: false,
          refusal: {
            code: "unknown_skill",
            field: "id",
            id,
            message: `skill is not registered: ${id}`,
          },
          transition: undefined,
        }
      }

      const pinnedVersion = source.version
      if (pinnedVersion !== undefined && pinnedVersion !== skill.version) {
        return auditFailure(skill, {
          code: "version_mismatch",
          field: "version",
          id,
          message: `skill ${id} is registered at version ${skill.version}, not the pinned version`,
          expectedSha256: skill.sha256,
        })
      }

      const pin = source.sha256
      if (pin !== undefined && (typeof pin !== "string" || !SHA256_HEX.test(pin))) {
        return auditFailure(skill, {
          code: "invalid_skill",
          field: "sha256",
          id,
          message: `skill load ${id}: sha256 must be a 64-character lowercase hex digest`,
          expectedSha256: skill.sha256,
        })
      }
      // The pin is the expectation when one is given: a roster that re-pins a skill is asking for
      // those exact bytes, and the bytes on disk are what must agree with it (S2 `skills`, S3 b).
      const expected = pin ?? skill.sha256

      const file = documentPath(root, skill.document)
      if (file === undefined) {
        return auditFailure(skill, {
          code: "unsafe_document_path",
          field: "document",
          id,
          message: `skill ${id}: document is not a repository-relative path inside the granted root`,
          expectedSha256: expected,
        })
      }

      const bytes = await readBytes(file)
      if (bytes === undefined) {
        return auditFailure(skill, {
          code: "missing_document",
          field: "document",
          id,
          message: `skill ${id}: document is not on disk`,
          expectedSha256: expected,
        })
      }

      const observed = sha256Of(bytes)
      if (observed !== expected) {
        return auditFailure(skill, {
          code: "digest_mismatch",
          field: "sha256",
          id,
          message: `skill ${id}: document digest does not match the registered digest: expected ${expected}, the bytes hash to ${observed}`,
          expectedSha256: expected,
          observedSha256: observed,
        })
      }

      recordLoad(audit, skill, expected, { result: "loaded", reason: "verified" })
      const document: LoadedSkillDocument = Object.freeze({
        id: skill.id,
        version: skill.version,
        sha256: observed,
        path: skill.document,
        text: bytes.toString("utf8"),
      })
      return { ok: true, document }
    } catch (error) {
      if (error instanceof SkillRefusalError) {
        return { ok: false, refusal: error.refusal, transition: undefined }
      }
      throw error
    }
  }

  return {
    register,
    load,
    list: () => [...registered.values()].sort((left, right) => compareIds(left.id, right.id)),
    get: (id: string) => registered.get(id),
  }
}
