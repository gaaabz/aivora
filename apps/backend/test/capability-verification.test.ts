import { createHash, generateKeyPairSync, sign as signBytes } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type {
  CapabilityRefusal,
  CapabilityRegistration,
  CapabilityTransitionOutcome,
  CapabilityVerificationOutcome,
  RegisteredCapability,
  VerifiedCapability,
} from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { type CapabilityRegistry, createCapabilityRegistry } from "../src/capability-registry.ts"
import { verifyCapability } from "../src/capability-verification.ts"

/**
 * S4 b / T3: manifest verification. Every case goes through the public interface — real files
 * in a temporary directory, real ed25519 signatures, the registry's own transitions — and no
 * assertion reaches into a helper or into the hash implementation.
 */

const ID = "aivora.skill.press-kit"
const VERSION = "1.0.0"
const PLATFORM = "linux-x64"
const ARTIFACT = "skills/press-kit/SKILL.md"
const PUBLISHER = "aivora.publisher.test"
const SIGNED = "# Press kit\n\nWrite the launch note for the campaign.\n"

/**
 * A publisher key pair per test. The harness only ever sees the public half; the test signs
 * the artifact the way a publisher's release script would.
 */
function publisherKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  return {
    publisher: PUBLISHER,
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    sign(bytes: string): string {
      return signBytes(null, Buffer.from(bytes), privateKey).toString("base64")
    },
  }
}

/** A §1.1 manifest whose two integrity claims both say `digest` for publisher `publisher`. */
function manifestFor(
  digest: string,
  options: { readonly publisher?: string; readonly artifact?: string } = {},
): Record<string, unknown> {
  const publisher = options.publisher ?? PUBLISHER
  const artifact = options.artifact ?? ARTIFACT
  const integrity = { sha256: digest, publisher }
  return {
    id: ID,
    version: VERSION,
    kind: "skill",
    runtime: "none",
    entrypoint: artifact,
    permissions: {},
    integrity,
    minHarnessVersion: "0.1.0",
    platforms: { [PLATFORM]: { artifact, integrity } },
    updates: { channel: "pinned", feedId: "aivora.feed.test" },
  }
}

function digestOf(bytes: string): string {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex")
}

let root: string
let registry: CapabilityRegistry
let keys: ReturnType<typeof publisherKeys>

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "aivora-capability-verify-"))
  registry = createCapabilityRegistry()
  keys = publisherKeys()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

interface PublishOptions {
  /** The bytes the publisher signed, and the ones the manifest's digest covers. */
  readonly signedBytes: string
  /** The bytes actually left on disk; defaults to the signed ones. */
  readonly bytes?: string
  /** The publisher the signature file names; defaults to the signing publisher. */
  readonly envelopePublisher?: string
}

/** Writes an artifact and its signature file, and answers the digest the manifest should declare. */
async function publish(options: PublishOptions): Promise<string> {
  const file = path.join(root, ARTIFACT)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, options.bytes ?? options.signedBytes)
  await writeFile(
    `${file}.sig.json`,
    JSON.stringify({
      publisher: options.envelopePublisher ?? PUBLISHER,
      signature: keys.sign(options.signedBytes),
    }),
  )
  return digestOf(options.signedBytes)
}

function verify(overrides: Partial<Parameters<typeof verifyCapability>[0]> = {}) {
  return verifyCapability({
    registry,
    id: ID,
    platform: PLATFORM,
    root,
    publishers: [keys],
    ...overrides,
  })
}

function expectRegistered(result: CapabilityRegistration): RegisteredCapability {
  if (!result.ok) {
    throw new Error(`expected a registration, got a refusal: ${result.refusal.message}`)
  }
  return result.capability
}

function expectRefused(
  result: CapabilityTransitionOutcome | CapabilityVerificationOutcome,
): CapabilityRefusal {
  if (result.ok) throw new Error(`expected a refusal, got state ${result.capability.state}`)
  return result.refusal
}

function expectAccepted(result: CapabilityTransitionOutcome): RegisteredCapability {
  if (!result.ok) throw new Error(`expected a transition, got a refusal: ${result.refusal.message}`)
  return result.capability
}

function expectVerified(result: CapabilityVerificationOutcome): VerifiedCapability {
  if (!result.ok) {
    throw new Error(`expected a verification, got a refusal: ${result.refusal.message}`)
  }
  return result.capability
}

/** Registers the manifest and answers a refused transition into `to`. */
function expectTransitionRefused(to: "installed" | "enabled" | "running") {
  const result = registry.transition(ID, {
    to,
    actor: "user",
    reason: "user-asked",
  })
  const refusal = expectRefused(result)
  expect(refusal.code).toBe("illegal_transition")
  expect(refusal.field).toBe("state")
  expect(result.ok ? undefined : result.transition?.result).toBe("refused")
  expect(registry.get(ID)?.state).toBe("discovered")
}

describe("a good artifact verifies", () => {
  it("moves to verified with the provenance measured from its bytes, and only then to installed", async () => {
    const digest = await publish({ signedBytes: SIGNED })
    expectRegistered(registry.register(manifestFor(digest)))

    const result = await verify()

    const capability = expectVerified(result)
    expect(capability.state).toBe("verified")
    expect(capability.provenance).toEqual({
      sha256: digestOf(SIGNED),
      publisher: PUBLISHER,
      platform: PLATFORM,
      artifact: ARTIFACT,
    })
    expect(result.transition).toEqual({
      id: ID,
      version: VERSION,
      from: "discovered",
      to: "verified",
      actor: "harness",
      reason: "artifact-verified",
      result: "accepted",
    })
    expect(registry.get(ID)?.state).toBe("verified")
    expect(registry.get(ID)?.provenance?.sha256).toBe(digestOf(SIGNED))

    // `installed` is reachable from `verified` — and never by jumping the queue.
    const installed = expectAccepted(
      registry.transition(ID, { to: "installed", actor: "user", reason: "user-installed" }),
    )
    expect(installed.state).toBe("installed")
    expect(installed.provenance?.sha256).toBe(digestOf(SIGNED))
  })
})

describe("a tampered artifact never reaches installed", () => {
  it("refuses a one-byte change with digest_mismatch and leaves the state discovered", async () => {
    // One byte different: the trailing newline of the signed file became an exclamation mark.
    const tampered = `${SIGNED.slice(0, -1)}!`
    const digest = await publish({ signedBytes: SIGNED, bytes: tampered })
    expectRegistered(registry.register(manifestFor(digest)))

    const result = await verify()

    const refusal = expectRefused(result)
    expect(refusal.code).toBe("digest_mismatch")
    expect(refusal.field).toBe("integrity.sha256")
    expect(refusal.message).toContain(digest)
    expect(refusal.message).toContain(digestOf(tampered))
    expect(registry.get(ID)?.state).toBe("discovered")
    expect(registry.get(ID)?.provenance).toBeUndefined()
    // The failed transition is what the audit holds (S4 b).
    expect(result.ok ? undefined : result.transition).toMatchObject({
      id: ID,
      version: VERSION,
      from: "discovered",
      to: "verified",
      actor: "harness",
      reason: "digest_mismatch",
      result: "refused",
    })

    expectTransitionRefused("installed")
  })

  it("refuses a rewritten manifest whose digest matches the tampered bytes but whose signature does not", async () => {
    const tampered = `${SIGNED.slice(0, -1)}!`
    await publish({ signedBytes: SIGNED, bytes: tampered })
    // An attacker who rewrites the manifest to the digest of the bytes they planted.
    expectRegistered(registry.register(manifestFor(digestOf(tampered))))

    const refusal = expectRefused(await verify())

    expect(refusal.code).toBe("signature_mismatch")
    expect(refusal.field).toBe("signature")
    expect(registry.get(ID)?.state).toBe("discovered")
    expectTransitionRefused("installed")
  })

  it("refuses a manifest whose declared publisher disagrees with the artifact's signed publisher", async () => {
    const digest = await publish({
      signedBytes: SIGNED,
      envelopePublisher: "aivora.publisher.other",
    })
    expectRegistered(registry.register(manifestFor(digest)))

    const refusal = expectRefused(await verify())

    expect(refusal.code).toBe("publisher_mismatch")
    expect(refusal.field).toBe("integrity.publisher")
    expect(refusal.message).toContain(PUBLISHER)
    expect(refusal.message).toContain("aivora.publisher.other")
    expect(registry.get(ID)?.state).toBe("discovered")
    expectTransitionRefused("installed")
  })

  it("refuses a publisher whose key this harness does not trust", async () => {
    const other = "aivora.publisher.untrusted"
    const digest = await publish({ signedBytes: SIGNED, envelopePublisher: other })
    expectRegistered(registry.register(manifestFor(digest, { publisher: other })))

    const refusal = expectRefused(await verify())

    expect(refusal.code).toBe("untrusted_publisher")
    expect(refusal.field).toBe("signature.publisher")
    expect(refusal.message).toContain(other)
    expect(registry.get(ID)?.state).toBe("discovered")
  })

  it("refuses a missing artifact", async () => {
    // Registered, never published: nothing is on disk at the declared path.
    expectRegistered(registry.register(manifestFor(digestOf(SIGNED))))

    const refusal = expectRefused(await verify())

    expect(refusal.code).toBe("missing_artifact")
    expect(refusal.field).toBe(`platforms.${PLATFORM}.artifact`)
    expect(registry.get(ID)?.state).toBe("discovered")
    expectTransitionRefused("installed")
  })

  it("refuses an artifact path that escapes the granted root", async () => {
    expectRegistered(registry.register(manifestFor(digestOf(SIGNED), { artifact: "../../x.md" })))

    const refusal = expectRefused(await verify())

    expect(refusal.code).toBe("unsafe_artifact_path")
    expect(refusal.field).toBe(`platforms.${PLATFORM}.artifact`)
    expect(registry.get(ID)?.state).toBe("discovered")
  })

  it("refuses a capability that was never registered", async () => {
    await publish({ signedBytes: SIGNED })

    const result = await verify({ id: "aivora.skill.unknown" })

    const refusal = expectRefused(result)
    expect(refusal.code).toBe("unknown_capability")
    expect(refusal.field).toBe("id")
    expect(result.ok ? undefined : result.transition).toBeUndefined()
  })

  it("refuses a platform the manifest does not declare", async () => {
    const digest = await publish({ signedBytes: SIGNED })
    expectRegistered(registry.register(manifestFor(digest)))

    const refusal = expectRefused(await verify({ platform: "darwin-arm64" }))

    expect(refusal.code).toBe("unsupported_platform")
    expect(refusal.field).toBe("platforms.darwin-arm64")
    expect(registry.get(ID)?.state).toBe("discovered")
  })
})

describe("the state machine refuses to jump ahead", () => {
  it.each(["installed", "enabled", "running"] as const)(
    "refuses %s straight from discovered",
    async (to) => {
      const digest = await publish({ signedBytes: SIGNED })
      expectRegistered(registry.register(manifestFor(digest)))

      const refusal = expectRefused(
        registry.transition(ID, { to, actor: "user", reason: "user-asked" }),
      )

      expect(refusal.code).toBe("illegal_transition")
      expect(refusal.field).toBe("state")
      expect(refusal.message).toContain("discovered")
      expect(refusal.message).toContain(to)
      expect(registry.get(ID)?.state).toBe("discovered")
    },
  )

  it("refuses a verified state nobody measured", () => {
    const digest = digestOf(SIGNED)
    expectRegistered(registry.register(manifestFor(digest)))

    const refusal = expectRefused(
      registry.transition(ID, { to: "verified", actor: "harness", reason: "trust-me" }),
    )

    expect(refusal.code).toBe("illegal_transition")
    expect(refusal.field).toBe("provenance")
    expect(registry.get(ID)?.state).toBe("discovered")
    expect(registry.get(ID)?.provenance).toBeUndefined()
    expectTransitionRefused("installed")
  })

  it("refuses to record provenance on any state but verified", () => {
    expectRegistered(registry.register(manifestFor(digestOf(SIGNED))))

    const refusal = expectRefused(
      registry.transition(ID, {
        to: "installed",
        actor: "user",
        reason: "user-installed",
        provenance: {
          sha256: digestOf(SIGNED),
          publisher: PUBLISHER,
          platform: PLATFORM,
          artifact: ARTIFACT,
        },
      }),
    )

    expect(refusal.code).toBe("illegal_transition")
    expect(registry.get(ID)?.provenance).toBeUndefined()
  })

  it("refuses a transition with no reason", async () => {
    const digest = await publish({ signedBytes: SIGNED })
    expectRegistered(registry.register(manifestFor(digest)))
    expectVerified(await verify())

    const refusal = expectRefused(
      registry.transition(ID, { to: "installed", actor: "user", reason: "" }),
    )

    expect(refusal.code).toBe("illegal_transition")
    expect(refusal.field).toBe("reason")
    expect(registry.get(ID)?.state).toBe("verified")
  })
})

describe("registration still stops at discovered", () => {
  it("holds no provenance until an artifact is measured", async () => {
    const digest = await publish({ signedBytes: SIGNED })

    const capability = expectRegistered(registry.register(manifestFor(digest)))

    expect(capability.state).toBe("discovered")
    expect(capability.provenance).toBeUndefined()
    expect(registry.list().map((entry) => entry.manifest.id)).toEqual([ID])
    expect(registry.get(ID)?.state).toBe("discovered")
  })
})
