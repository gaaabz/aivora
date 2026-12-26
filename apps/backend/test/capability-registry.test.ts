import type {
  CapabilityRefusal,
  CapabilityRegistration,
  RegisteredCapability,
} from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import { createCapabilityRegistry } from "../src/capability-registry.ts"

/**
 * S4 a / T2: the capability registry is the harness's front door for §1.1 manifests, so every
 * way it can refuse one is pinned here. Everything goes through the public interface
 * (`register`, `list`, `get`); no assertion reaches into the registry's storage.
 */

/** The `sha256` of "test", so the accepted digest looks like a real one. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

/** A manifest that satisfies §1.1 in full; each case overrides one field of it. */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "aivora.skill.press-kit",
    version: "1.0.0",
    kind: "skill",
    runtime: "none",
    entrypoint: "skills/press-kit/SKILL.md",
    permissions: {},
    integrity: { sha256: DIGEST, publisher: "aivora.publisher.test" },
    minHarnessVersion: "0.1.0",
    platforms: {
      "linux-x64": {
        artifact: "skills/press-kit/SKILL.md",
        integrity: { sha256: DIGEST, publisher: "aivora.publisher.test" },
      },
    },
    updates: { channel: "pinned", feedId: "aivora.feed.test" },
    ...overrides,
  }
}

/** The base manifest minus one field, the way a short manifest file arrives. */
function without(field: string): Record<string, unknown> {
  const copy = manifest()
  delete copy[field]
  return copy
}

function expectRegistered(result: CapabilityRegistration): RegisteredCapability {
  if (!result.ok)
    throw new Error(`expected a registration, got a refusal: ${result.refusal.message}`)
  return result.capability
}

function expectRefused(result: CapabilityRegistration): CapabilityRefusal {
  if (result.ok) {
    throw new Error(`expected a refusal, got a registration for ${result.capability.manifest.id}`)
  }
  return result.refusal
}

describe("the capability registry accepts a valid manifest", () => {
  it("registers it and lists it as discovered", () => {
    const registry = createCapabilityRegistry()

    const capability = expectRegistered(registry.register(manifest()))

    expect(capability.manifest.id).toBe("aivora.skill.press-kit")
    expect(capability.manifest.version).toBe("1.0.0")
    expect(capability.manifest.kind).toBe("skill")
    expect(capability.manifest.integrity.sha256).toBe(DIGEST)
    expect(capability.state).toBe("discovered")
    expect(registry.list().map((entry) => entry.manifest.id)).toEqual(["aivora.skill.press-kit"])
    expect(registry.get("aivora.skill.press-kit")?.manifest.version).toBe("1.0.0")
    expect(registry.get("aivora.skill.unknown")).toBeUndefined()
  })

  it("reads an absent permissions object as no permissions, never as all of them", () => {
    const registry = createCapabilityRegistry()

    const capability = expectRegistered(registry.register(without("permissions")))

    expect(capability.manifest.permissions).toEqual({})
  })

  it("hands back a manifest a caller cannot mutate", () => {
    const registry = createCapabilityRegistry()

    const capability = expectRegistered(registry.register(manifest()))

    expect(Object.isFrozen(capability.manifest)).toBe(true)
    expect(Object.isFrozen(capability.manifest.permissions)).toBe(true)
  })
})

interface RefusalCase {
  readonly name: string
  readonly manifest: unknown
  readonly field: string
  readonly message: string
}

const refusals: readonly RefusalCase[] = [
  {
    name: "an id that is missing",
    manifest: without("id"),
    field: "id",
    message: "capability manifest id is required",
  },
  {
    name: "an empty id",
    manifest: manifest({ id: "" }),
    field: "id",
    message: "capability manifest id is required",
  },
  {
    name: "an id that is not reverse-DNS",
    manifest: manifest({ id: "Press-Kit" }),
    field: "id",
    message: "capability manifest id is not reverse-DNS",
  },
  {
    name: "an unknown kind",
    manifest: manifest({ kind: "widget" }),
    field: "kind",
    message: "capability manifest kind is not one of: skill, tool, hook, mcp",
  },
  {
    name: "a runtime that does not match the kind",
    manifest: manifest({ kind: "skill", runtime: "node" }),
    field: "runtime",
    message: "capability manifest runtime does not match kind",
  },
  {
    name: "a permission that is not a list",
    manifest: manifest({ permissions: { "fs.write": "artifacts/**" } }),
    field: "permissions.fs.write",
    message: "capability manifest permissions.fs.write must be a list of non-empty strings",
  },
  {
    name: "net.hosts that is not a list",
    manifest: manifest({ permissions: { "net.hosts": "example.com" } }),
    field: "permissions.net.hosts",
    message: "capability manifest permissions.net.hosts must be a list of non-empty strings",
  },
  {
    name: "a digest that is not a 64-hex string",
    manifest: manifest({ integrity: { sha256: "abc123", publisher: "aivora.publisher.test" } }),
    field: "integrity.sha256",
    message: "capability manifest integrity.sha256 must be a 64-character lowercase hex digest",
  },
  {
    name: "an uppercase digest",
    manifest: manifest({
      integrity: { sha256: DIGEST.toUpperCase(), publisher: "aivora.publisher.test" },
    }),
    field: "integrity.sha256",
    message: "capability manifest integrity.sha256 must be a 64-character lowercase hex digest",
  },
  {
    name: "an integrity without a publisher",
    manifest: manifest({ integrity: { sha256: DIGEST } }),
    field: "integrity.publisher",
    message: "capability manifest integrity.publisher is required",
  },
  {
    name: "a missing minHarnessVersion",
    manifest: without("minHarnessVersion"),
    field: "minHarnessVersion",
    message: "capability manifest minHarnessVersion is required",
  },
  {
    name: "a missing version",
    manifest: without("version"),
    field: "version",
    message: "capability manifest version is required",
  },
  {
    name: "a version that is not semver",
    manifest: manifest({ version: "one" }),
    field: "version",
    message: "capability manifest version is not semver",
  },
  {
    name: "an absolute entrypoint",
    manifest: manifest({ entrypoint: "/opt/aivora/tool.js" }),
    field: "entrypoint",
    message: "capability manifest entrypoint is absolute",
  },
  {
    name: "a `**` glob",
    manifest: manifest({ permissions: { "fs.read": ["artifacts/**"] } }),
    field: "permissions.fs.read",
    message: 'capability manifest permissions.fs.read rejects "**"',
  },
  {
    name: "a wildcard host",
    manifest: manifest({ permissions: { "net.hosts": ["*.example.com"] } }),
    field: "permissions.net.hosts",
    message: "capability manifest permissions.net.hosts must be explicit hostnames",
  },
  {
    name: "an undeclared permission",
    manifest: manifest({ permissions: { "fs.execute": [] } }),
    field: "permissions.fs.execute",
    message: "capability manifest permissions.fs.execute is not a declared permission",
  },
  {
    name: "a flag permission that is not a boolean",
    manifest: manifest({ permissions: { ui: "yes" } }),
    field: "permissions.ui",
    message: "capability manifest permissions.ui must be a boolean",
  },
  {
    name: "agent.context without a byte budget",
    manifest: manifest({ permissions: { "agent.context": { enabled: true } } }),
    field: "permissions.agent.context",
    message:
      "capability manifest permissions.agent.context must be an object with a non-negative integer maxBytes",
  },
  {
    name: "a permissions value that is not an object",
    manifest: manifest({ permissions: "all" }),
    field: "permissions",
    message: "capability manifest permissions must be an object",
  },
  {
    name: "no platform at all",
    manifest: manifest({ platforms: {} }),
    field: "platforms",
    message: "capability manifest platforms must declare at least one platform",
  },
  {
    name: "an unknown update channel",
    manifest: manifest({ updates: { channel: "nightly", feedId: "aivora.feed.test" } }),
    field: "updates.channel",
    message: "capability manifest updates.channel is not one of: stable, beta, pinned",
  },
  {
    name: "a missing updates feed",
    manifest: manifest({ updates: { channel: "stable" } }),
    field: "updates.feedId",
    message: "capability manifest updates.feedId is required",
  },
  {
    name: "a manifest that is not an object",
    manifest: null,
    field: "manifest",
    message: "capability manifest must be an object",
  },
]

describe("the registry refuses a malformed manifest", () => {
  it.each(refusals)("$name", ({ manifest: input, field, message }) => {
    const registry = createCapabilityRegistry()

    const refusal = expectRefused(registry.register(input))

    expect(refusal.code).toBe("invalid_manifest")
    expect(refusal.field).toBe(field)
    expect(refusal.message).toBe(message)
    expect(refusal.message).toContain(field)
    // A refused manifest stores nothing.
    expect(registry.list()).toEqual([])
  })

  it("never echoes the offending value in the refusal", () => {
    const secret = "sk-live-5f1c2b-do-not-log"
    const malformed = "deadbeefcafe"

    const secretRefusal = expectRefused(
      createCapabilityRegistry().register(manifest({ permissions: { secrets: secret } })),
    )
    const digestRefusal = expectRefused(
      createCapabilityRegistry().register(
        manifest({ integrity: { sha256: malformed, publisher: "aivora.publisher.test" } }),
      ),
    )

    expect(secretRefusal.field).toBe("permissions.secrets")
    expect(secretRefusal.message).not.toContain(secret)
    expect(digestRefusal.message).not.toContain(malformed)
  })
})

describe("the registry refuses a second registration of the same id", () => {
  it("keeps the first one instead of overwriting it", () => {
    const registry = createCapabilityRegistry()
    expectRegistered(registry.register(manifest()))

    const refusal = expectRefused(registry.register(manifest({ version: "2.0.0" })))

    expect(refusal.code).toBe("duplicate_capability")
    expect(refusal.field).toBe("id")
    expect(refusal.message).toBe("capability id is already registered: aivora.skill.press-kit")
    expect(registry.list().map((entry) => entry.manifest.version)).toEqual(["1.0.0"])
    expect(registry.get("aivora.skill.press-kit")?.manifest.version).toBe("1.0.0")
  })
})

describe("listing is stable and deterministic", () => {
  it("orders by id whatever the registration order was, and repeats the same answer", () => {
    const registry = createCapabilityRegistry()
    for (const id of ["aivora.skill.zeta", "aivora.tool.mid", "aivora.skill.alpha"]) {
      expectRegistered(registry.register(manifest({ id })))
    }

    const ids = registry.list().map((entry) => entry.manifest.id)

    expect(ids).toEqual(["aivora.skill.alpha", "aivora.skill.zeta", "aivora.tool.mid"])
    expect(registry.list().map((entry) => entry.manifest.id)).toEqual(ids)
  })

  it("cannot be changed by mutating the list it returns", () => {
    const registry = createCapabilityRegistry()
    expectRegistered(registry.register(manifest()))
    expectRegistered(registry.register(manifest({ id: "aivora.skill.alpha" })))

    const handed = registry.list() as RegisteredCapability[]
    handed.length = 0

    expect(registry.list()).toHaveLength(2)
  })
})
