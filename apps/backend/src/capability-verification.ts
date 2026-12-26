import { createHash, verify as verifySignature } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import type {
  CapabilityPlatform,
  CapabilityProvenance,
  CapabilityRefusalCode,
  CapabilityTransition,
  CapabilityVerificationOutcome,
  RegisteredCapability,
} from "@aivora/contracts"
import type { CapabilityRegistry } from "./capability-registry.ts"

/**
 * Manifest verification (S4 b / T3): the artifact's real digest, compared against the
 * manifest's claim, before anything may be called `verified`.
 *
 * The rule this file exists for is that **nothing the caller says is evidence**: the request
 * carries a registry, an id, a platform, a root and a trusted key list — never a digest, a
 * publisher or a signature. The bytes are read from disk here, the digest is computed here, the
 * publisher is the one that actually signed those bytes, and only a measurement that agrees
 * with the manifest's `integrity` claim is handed to the registry as provenance (§1.3).
 *
 * Two artifact files take part in a verification, both resolved inside the granted root:
 *  - the artifact itself, at the manifest platform's relative `artifact` path;
 *  - its signature file, `<artifact>.sig.json`, carrying `{ publisher, signature }` where the
 *    signature is base64 ed25519 over the artifact's exact bytes. The publisher named there is
 *    the *recorded* publisher: a manifest that declares a different one is refused, and so is a
 *    publisher whose key this harness does not hold.
 *
 * Every refusal is a `CapabilityRefusal` naming the offending field, and it carries the
 * transition it attempted to make, refused, so the audit records a failed transition and not
 * only a successful one. A refusal never moves the state: a tampered artifact stays
 * `discovered`, and `installed` is unreachable for it (§1.3).
 */

/** The suffix of an artifact's signature file, beside the artifact at its declared path. */
export const SIGNATURE_SUFFIX = ".sig.json"

/** One trusted publisher key: the id a manifest may name and the ed25519 key it signs with. */
export interface PublisherKey {
  readonly publisher: string
  /** PEM-encoded ed25519 public key (SPKI). */
  readonly publicKey: string
}

export interface CapabilityVerificationRequest {
  readonly registry: CapabilityRegistry
  readonly id: string
  /** Whose artifact to measure, e.g. `linux-x64`; §9 refuses a manifest without it. */
  readonly platform: string
  /** Absolute directory the manifest's relative artifact paths resolve inside. */
  readonly root: string
  /** Every publisher key this harness trusts; a publisher missing here cannot verify. */
  readonly publishers: readonly PublisherKey[]
}

/** What a signature file declares, before any of it is trusted. */
interface SignatureEnvelope {
  readonly publisher: string
  readonly signature: string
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
 * The absolute path of a manifest artifact, or `undefined` when it does not stay inside the
 * root: a manifest is data from outside, and a path that escapes the granted root is refused
 * rather than read (§3: nothing above the granted roots).
 */
function resolveInside(root: string, artifact: string): string | undefined {
  if (path.isAbsolute(artifact)) return undefined
  const base = path.resolve(root)
  const resolved = path.resolve(base, artifact)
  if (!resolved.startsWith(`${base}${path.sep}`)) return undefined
  return resolved
}

/** The declared shape of a signature file, or `undefined` when it is absent or unreadable. */
async function readSignature(file: string): Promise<SignatureEnvelope | undefined> {
  const bytes = await readBytes(file)
  if (bytes === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString("utf8"))
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null) return undefined
  const envelope = parsed as Record<string, unknown>
  const { publisher, signature } = envelope
  if (typeof publisher !== "string" || publisher.length === 0) return undefined
  if (typeof signature !== "string" || signature.length === 0) return undefined
  return { publisher, signature }
}

/** Whether `signature` is a valid signature over `bytes` by the holder of `publicKey`. */
function signatureMatches(bytes: Buffer, signature: string, publicKey: string): boolean {
  const signed = Buffer.from(signature, "base64")
  if (signed.length === 0) return false
  try {
    return verifySignature(null, bytes, publicKey, signed)
  } catch {
    // An unusable key or signature is a failed verification, not a crash.
    return false
  }
}

/** §7 `capability.transition` for an attempt that did not happen, so the audit holds it. */
function refusedTransition(
  capability: RegisteredCapability,
  reason: CapabilityRefusalCode,
): CapabilityTransition {
  return {
    id: capability.manifest.id,
    version: capability.manifest.version,
    from: capability.state,
    to: "verified",
    actor: "harness",
    reason,
    result: "refused",
  }
}

/**
 * Measures one artifact and, when the measurement agrees with the manifest, moves the
 * capability to `verified` with that provenance.
 *
 * Order matters and is the security property: the digest is compared before the signature, so
 * a tampered byte is reported as `digest_mismatch` rather than as a signature failure, and the
 * manifest's claim is only ever compared against a value computed from the bytes.
 */
export async function verifyCapability(
  request: CapabilityVerificationRequest,
): Promise<CapabilityVerificationOutcome> {
  const capability = request.registry.get(request.id)
  if (capability === undefined) {
    return {
      ok: false,
      refusal: {
        code: "unknown_capability",
        field: "id",
        message: `capability is not registered: ${request.id}`,
      },
      transition: undefined,
    }
  }

  /** A refusal that also records the transition it stopped, in the audit's shape. */
  const refuse = (
    code: CapabilityRefusalCode,
    field: string,
    message: string,
  ): CapabilityVerificationOutcome => ({
    ok: false,
    refusal: { code, field, message },
    transition: refusedTransition(capability, code),
  })

  const at = `platforms.${request.platform}`
  const platform: CapabilityPlatform | undefined = capability.manifest.platforms[request.platform]
  if (platform === undefined) {
    return refuse(
      "unsupported_platform",
      at,
      `capability manifest does not declare platform ${request.platform}`,
    )
  }

  const artifactPath = resolveInside(request.root, platform.artifact)
  if (artifactPath === undefined) {
    return refuse(
      "unsafe_artifact_path",
      `${at}.artifact`,
      "capability artifact path is not inside the granted root",
    )
  }

  const bytes = await readBytes(artifactPath)
  if (bytes === undefined) {
    return refuse("missing_artifact", `${at}.artifact`, "capability artifact is not on disk")
  }

  const measured = sha256Of(bytes)
  const claimed = capability.manifest.integrity
  if (measured !== claimed.sha256) {
    return refuse(
      "digest_mismatch",
      "integrity.sha256",
      `capability artifact digest does not match the manifest: manifest declares ${claimed.sha256}, the bytes hash to ${measured}`,
    )
  }
  if (measured !== platform.integrity.sha256) {
    return refuse(
      "digest_mismatch",
      `${at}.integrity.sha256`,
      `capability artifact digest does not match the platform entry: platform declares ${platform.integrity.sha256}, the bytes hash to ${measured}`,
    )
  }

  const signature = await readSignature(`${artifactPath}${SIGNATURE_SUFFIX}`)
  if (signature === undefined) {
    return refuse(
      "signature_mismatch",
      "signature",
      "capability artifact has no readable publisher signature beside it",
    )
  }

  // The publisher recorded for the artifact is the one that signed the bytes; the manifest's
  // claim is only allowed to agree with it, never to supply it.
  if (signature.publisher !== claimed.publisher) {
    return refuse(
      "publisher_mismatch",
      "integrity.publisher",
      `capability artifact publisher does not match the manifest: manifest declares ${claimed.publisher}, the artifact is signed by ${signature.publisher}`,
    )
  }
  if (signature.publisher !== platform.integrity.publisher) {
    return refuse(
      "publisher_mismatch",
      `${at}.integrity.publisher`,
      `capability artifact publisher does not match the platform entry: platform declares ${platform.integrity.publisher}, the artifact is signed by ${signature.publisher}`,
    )
  }

  const trusted = request.publishers.find((key) => key.publisher === signature.publisher)
  if (trusted === undefined) {
    return refuse(
      "untrusted_publisher",
      "signature.publisher",
      `no trusted key for the artifact's publisher: ${signature.publisher}`,
    )
  }
  if (!signatureMatches(bytes, signature.signature, trusted.publicKey)) {
    return refuse(
      "signature_mismatch",
      "signature",
      `capability artifact signature does not verify for publisher ${signature.publisher}`,
    )
  }

  const provenance: CapabilityProvenance = {
    sha256: measured,
    publisher: signature.publisher,
    platform: request.platform,
    artifact: platform.artifact,
  }
  const moved = request.registry.transition(request.id, {
    to: "verified",
    actor: "harness",
    reason: "artifact-verified",
    provenance,
  })
  if (!moved.ok) return moved

  return {
    ok: true,
    capability: {
      manifest: moved.capability.manifest,
      state: "verified",
      provenance,
    },
    transition: moved.transition,
  }
}
