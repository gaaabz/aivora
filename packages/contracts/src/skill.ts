import type { CapabilityTransition } from "./capability.ts"

/**
 * The skill shapes for S3 (types only, no runtime code).
 *
 * `docs/HARNESS-CONTRACT.md` §1 says what a `skill` capability *is* — "markdown instructions an
 * agent loads into its context", kind `skill`, runtime `none` — and §1.1 fixes the manifest every
 * capability ships. The agency-director spec's S3 adds the three rules a skill needs on top of
 * that: registration in the same registry as any other capability, a digest over the document's
 * exact bytes that the harness computes itself, and verification **before every load** rather than
 * only at install.
 *
 * That last rule is why these shapes are not the capability shapes: a capability is verified once,
 * from an artifact on a disk the install step read, and then moves through §1.3. A skill's
 * document is read again on every load, because a file can change between two sessions, so a load
 * answers with the bytes it measured and a digest it verified — or with a refusal that names both
 * digests. `VerifiedCapability` cannot express that: it is a state, not an observation.
 *
 * The rules these shapes make structural:
 *  - nothing a caller passes names a digest. `SkillRegistration` is derived from the bytes the
 *    harness read (S3 b), and a `SkillLoadRequest` may only *pin* one — the roster's pin (S2
 *    `skills[].sha256`), never a replacement for the measurement,
 *  - a load that is refused carries no document: `SkillLoad`'s refusal arm has no `text`, so a
 *    caller cannot hand a session the bytes of a document that failed verification (S3 c),
 *  - the refusal names the skill `id`, the expected digest and the observed one. That is public
 *    data and it is the whole point of a legible `digest_mismatch`.
 */

/**
 * Why a registration or a load was refused.
 *
 * `digest_mismatch` is S3 c's own reason and the one the lifecycle records, so its value is fixed
 * by the spec rather than by this file. The others are the ways a document cannot be measured at
 * all: a malformed declaration, a document that is not inside the granted root (§3: nothing above
 * the granted roots), a document that is not there, a pin naming another version, or an id that
 * was never registered.
 */
export type SkillRefusalCode =
  | "invalid_skill"
  | "duplicate_skill"
  | "unknown_skill"
  | "unsafe_document_path"
  | "missing_document"
  | "version_mismatch"
  | "digest_mismatch"

/**
 * A refused registration or load, in the shape every layer carries.
 *
 * The two digests are optional because not every refusal has both: an unregistered id has neither,
 * and a document that is not on disk has only the expected one. When both are present the message
 * names both, which is what makes a `digest_mismatch` a legible error for the session that needed
 * the skill (S3 c).
 */
export interface SkillRefusal {
  readonly code: SkillRefusalCode
  /** Dotted path of the offending field, e.g. `document`, `id`, `sha256` or `version`. */
  readonly field: string
  /** The skill id the refusal is about, so a caller never has to re-derive it. */
  readonly id: string
  readonly message: string
  /** The digest the load verified against: the registration's, or the pin's when one was given. */
  readonly expectedSha256?: string
  /** The digest computed from the bytes as they are now. Absent when nothing could be read. */
  readonly observedSha256?: string
}

/**
 * A registered skill: its declaration, and the measurement the registration made from the bytes.
 *
 * `sha256` is not a caller's input. It is what `node:crypto` answered for the document at
 * registration time, and it is the value every later load is compared against (S3 b).
 */
export interface RegisteredSkill {
  readonly id: string
  readonly version: string
  /** `sha256` over the document's exact bytes, 64 lowercase hex characters, computed by the harness. */
  readonly sha256: string
  /** The document's repository-relative path, inside the root the registry was given (§3). */
  readonly document: string
  /** The document's byte length, which the declaration's `agent.context.maxBytes` declares. */
  readonly bytes: number
}

/** The outcome of one registration: the measured skill, or the refusal that stopped it. */
export type SkillRegistration =
  | { readonly ok: true; readonly skill: RegisteredSkill }
  | { readonly ok: false; readonly refusal: SkillRefusal }

/**
 * A pin to load against. S3 b's "verified before every load" means the expectation can change
 * between two loads — the roster re-pins a worker's skill — so a load may name the `version` and
 * the `sha256` it requires. Both are optional: absent, the registration's own values are used.
 */
export interface SkillLoadRequest {
  readonly id: string
  readonly version?: string
  /** The digest the caller requires, e.g. a roster pin. Never a replacement for the measurement. */
  readonly sha256?: string
}

/** The document a successful load hands to a session: its text and the digest that was verified. */
export interface LoadedSkillDocument {
  readonly id: string
  readonly version: string
  /** The digest this load verified: the pin's, or the registration's when no pin was given. */
  readonly sha256: string
  /** The document's repository-relative path. */
  readonly path: string
  /** The document's exact text, as read and measured for this load. */
  readonly text: string
}

/**
 * The outcome of one load: the document and its verified digest, or the refusal.
 *
 * The refusal arm also carries the §1.3 transition the refusal caused (`failed`, reason
 * `digest_mismatch`, S3 c) so a caller can append it to the audit. It is `undefined` when the
 * capability is not declared in a registry, or when the load stopped before a transition applied.
 */
export type SkillLoad =
  | { readonly ok: true; readonly document: LoadedSkillDocument }
  | {
      readonly ok: false
      readonly refusal: SkillRefusal
      readonly transition: CapabilityTransition | undefined
    }

/** One entry of the committed skill catalog (`apps/backend/src/agency-skills.json`). */
export interface SkillCatalogEntry {
  readonly id: string
  readonly version: string
  /** Repository-relative path of the markdown document, inside the workspace root (§3). */
  readonly document: string
}

/**
 * The outcome of verifying a roster's skill pins against a skill registry (S2 `skills`, S3 b).
 *
 * On success it carries the documents that were loaded and measured; on failure the skill refusal
 * whose `field` is prefixed with the roster path it came from (`workers.1.skills.0.sha256`), so the
 * refusal points at the pin a reader has to fix.
 */
export type TeamSkillsOutcome =
  | { readonly ok: true; readonly documents: readonly LoadedSkillDocument[] }
  | { readonly ok: false; readonly refusal: SkillRefusal }
