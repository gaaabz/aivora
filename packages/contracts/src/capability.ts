/**
 * Capability shapes from `docs/HARNESS-CONTRACT.md` §1 (types only, no runtime code).
 *
 * The three clauses this file describes:
 *  - §1.1 the manifest every capability ships exactly one of,
 *  - §1.2 the permissions it declares, enumerated and shown before install,
 *  - §1.3 the lifecycle states a registered capability passes through.
 *
 * The runtime meaning of these fields (what is refused and why) is `apps/backend`'s: this
 * file only fixes the shapes both sides agree on.
 */

/** §1: the four kinds of installable unit. */
export type CapabilityKind = "skill" | "tool" | "hook" | "mcp"

/** §1: the runtime a kind is allowed to use; a skill is data and runs nothing. */
export type CapabilityRuntime = "none" | "node" | "binary" | "http" | "stdio"

/** §1.1 `updates.channel`; `pinned` never updates. */
export type UpdateChannel = "stable" | "beta" | "pinned"

/**
 * §1.2 `agent.context`: presence of the key is the permission, `maxBytes` bounds how much
 * text the capability may contribute to an agent context.
 */
export interface AgentContextPermission {
  readonly maxBytes: number
}

/**
 * §1.2 permissions, declared and enumerated.
 *
 * An absent key is an absent permission, never a wide one: absence of `permissions` as a
 * whole means the capability holds no permissions at all.
 */
export interface CapabilityPermissions {
  /** Explicit paths or globs inside a scope the user picks; `**` is rejected. */
  readonly "fs.read"?: readonly string[]
  /** As `fs.read`, for writes. */
  readonly "fs.write"?: readonly string[]
  /** Explicit hostnames; no wildcard TLDs. */
  readonly "net.hosts"?: readonly string[]
  /** The **names** of secret handles it may request — never the values (§6). */
  readonly secrets?: readonly string[]
  /** Whether it may start other processes. */
  readonly "process.spawn"?: boolean
  /** Whether it may open a surface: panel, webview, notification. */
  readonly ui?: boolean
  readonly "agent.context"?: AgentContextPermission
}

/** §1.1 `integrity`: the artifact's digest plus the publisher's public key id (§1.3 verification). */
export interface CapabilityIntegrity {
  /** `sha256` over the artifact's exact bytes: 64 lowercase hex characters. */
  readonly sha256: string
  /** Publisher public key id the artifact's signature is verified against. */
  readonly publisher: string
}

/** §1.1/§9: one platform's artifact and its digest; a platform with no artifact is unsupported. */
export interface CapabilityPlatform {
  /** Relative path or URL, never an absolute path. */
  readonly artifact: string
  readonly integrity: CapabilityIntegrity
}

/** §1.1 `updates`: the channel it follows and the feed it follows it from. */
export interface CapabilityUpdates {
  readonly channel: UpdateChannel
  readonly feedId: string
}

/**
 * §1.1 manifest: exactly one per capability.
 *
 * `id` is reverse-DNS, globally unique and immutable once published; `version` is immutable
 * per published version. In the source file `permissions` may be absent (no permissions);
 * the harness holds it as an always-present object so nothing reads absence as "all".
 */
export interface CapabilityManifest {
  readonly id: string
  readonly version: string
  readonly kind: CapabilityKind
  readonly runtime: CapabilityRuntime
  readonly entrypoint: string
  readonly permissions: CapabilityPermissions
  readonly integrity: CapabilityIntegrity
  /** The harness refuses an older version rather than half-running the capability. */
  readonly minHarnessVersion: string
  readonly platforms: Readonly<Record<string, CapabilityPlatform>>
  readonly updates: CapabilityUpdates
}

/** §1.3 lifecycle: every transition appends an audit record with actor and reason. */
export type CapabilityState =
  | "discovered"
  | "verified"
  | "installed"
  | "enabled"
  | "running"
  | "failed"
  | "disabled"
  | "uninstalled"

/**
 * The facts measured from an artifact's bytes: `sha256` over the exact bytes, plus the
 * publisher whose key signed them.
 *
 * Neither value is copied from the manifest's `integrity` claim. The claim is only ever
 * compared against them (§1.3), which is why a manifest that disagrees records nothing.
 */
export interface CapabilityProvenance {
  readonly sha256: string
  readonly publisher: string
  /** The manifest platform whose artifact was measured, e.g. `linux-x64` (§9). */
  readonly platform: string
  /** The manifest's relative artifact path that was read. */
  readonly artifact: string
}

/**
 * A registered capability: its validated manifest, where it sits in §1.3's lifecycle, and —
 * once verified — the provenance measured from its artifact.
 */
export interface RegisteredCapability {
  readonly manifest: CapabilityManifest
  readonly state: CapabilityState
  readonly provenance?: CapabilityProvenance
}

/** §1.3: the harness measures, the user consents. A capability never transitions itself. */
export type CapabilityTransitionActor = "harness" | "user"

/** §1.3 one transition request. `provenance` is what only a measurement can supply. */
export interface CapabilityTransitionRequest {
  readonly to: CapabilityState
  readonly actor: CapabilityTransitionActor
  readonly reason: string
  readonly provenance?: CapabilityProvenance
}

/**
 * §7 `capability.transition`, shaped for the append-only audit: id, version, from, to, actor
 * and reason, plus `result` because a refused attempt is recorded too.
 */
export interface CapabilityTransition {
  readonly id: string
  readonly version: string
  readonly from: CapabilityState
  readonly to: CapabilityState
  readonly actor: CapabilityTransitionActor
  readonly reason: string
  readonly result: "accepted" | "refused"
}

/** The outcome of one transition: the moved capability, or the refusal that stopped it. */
export type CapabilityTransitionOutcome =
  | {
      readonly ok: true
      readonly capability: RegisteredCapability
      readonly transition: CapabilityTransition
    }
  | {
      readonly ok: false
      readonly refusal: CapabilityRefusal
      /** Absent only when there is no state to transition from (an unknown `id`). */
      readonly transition: CapabilityTransition | undefined
    }

/** A capability that reached `verified`: the state and the measured provenance are both there. */
export interface VerifiedCapability extends RegisteredCapability {
  readonly state: "verified"
  readonly provenance: CapabilityProvenance
}

/** The outcome of verifying one artifact: it moved to `verified`, or it did not. */
export type CapabilityVerificationOutcome =
  | {
      readonly ok: true
      readonly capability: VerifiedCapability
      readonly transition: CapabilityTransition
    }
  | {
      readonly ok: false
      readonly refusal: CapabilityRefusal
      readonly transition: CapabilityTransition | undefined
    }

/**
 * Why a registration, a verification or a transition was refused.
 *
 * `message` names the offending field. A malformed manifest's refusal never echoes its value:
 * a refusal can be shown and stored without leaking a path or a secret name. A verification
 * refusal may name the expected and the observed digest or publisher, which are public data
 * and are the whole point of a legible `digest_mismatch`.
 */
export type CapabilityRefusalCode =
  | "invalid_manifest"
  | "duplicate_capability"
  | "unknown_capability"
  | "unsupported_platform"
  | "unsafe_artifact_path"
  | "missing_artifact"
  | "digest_mismatch"
  | "publisher_mismatch"
  | "untrusted_publisher"
  | "signature_mismatch"
  | "illegal_transition"

/** A refused registration, verification or transition, in the shape every layer carries. */
export interface CapabilityRefusal {
  readonly code: CapabilityRefusalCode
  /** Dotted path of the offending field, e.g. `integrity.sha256` or `permissions.fs.write`. */
  readonly field: string
  readonly message: string
}

/** The outcome of one registration attempt: either the stored capability or a refusal. */
export type CapabilityRegistration =
  | { readonly ok: true; readonly capability: RegisteredCapability }
  | { readonly ok: false; readonly refusal: CapabilityRefusal }
