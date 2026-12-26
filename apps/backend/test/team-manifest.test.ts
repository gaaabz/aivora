import path from "node:path"
import type { TeamRefusal } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import { type CapabilityRegistry, createCapabilityRegistry } from "../src/capability-registry.ts"
import {
  DIRECTOR_AGENT_ID,
  directorGrant,
  loadAgencyTeam,
  readTeamManifest,
  type Team,
  type TeamLoad,
} from "../src/team-manifest.ts"

/**
 * S2 / T8: the team is a checked artifact, not prose in a prompt.
 *
 * Everything here goes through the public interface — `loadAgencyTeam`, `readTeamManifest`,
 * `directorGrant` and the team's own `worker` lookup. Nothing reaches into how the reader stores
 * what it read, and every refusal is asserted by `code` and `field`, the two things a caller can
 * branch on.
 */

/** The repository root: `apps/backend/test` is three levels down from it. */
const ROOT = path.resolve(import.meta.dirname, "../../..")

/** The capability ids the committed roster references, spelled out rather than read from it. */
const SKILL_IDS = [
  "aivora.skill.market-brief",
  "aivora.skill.press-kit",
  "aivora.skill.review-checklist",
  "aivora.skill.director-agency",
]
const TOOL_IDS = [
  "aivora.director.delegate",
  "aivora.tool.artifact.write",
  "aivora.tool.browser.navigate",
  "aivora.tool.browser.read-text",
  "aivora.tool.browser.click",
  "aivora.tool.browser.type",
]
const ALL_CAPABILITIES = [...SKILL_IDS, ...TOOL_IDS]

const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

/** A §1.1 manifest for one of the ids above; the roster only ever names capabilities by id. */
function capabilityManifest(id: string): Record<string, unknown> {
  const kind = id.includes(".skill.") ? "skill" : "tool"
  return {
    id,
    version: "1.0.0",
    kind,
    runtime: kind === "skill" ? "none" : "node",
    entrypoint: `${kind}s/${id}/index.js`,
    permissions: {},
    integrity: { sha256: DIGEST, publisher: "aivora.publisher.test" },
    minHarnessVersion: "0.1.0",
    platforms: {
      "linux-x64": {
        artifact: `${kind}s/${id}/index.js`,
        integrity: { sha256: DIGEST, publisher: "aivora.publisher.test" },
      },
    },
    updates: { channel: "pinned", feedId: "aivora.feed.test" },
  }
}

function registryWith(ids: readonly string[] = ALL_CAPABILITIES): CapabilityRegistry {
  const registry = createCapabilityRegistry()
  for (const id of ids) {
    const registered = registry.register(capabilityManifest(id))
    if (!registered.ok) throw new Error(`fixture manifest refused: ${registered.refusal.message}`)
  }
  return registry
}

/** One worker entry that satisfies S2 in full; each case overrides one field of it. */
function worker(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "aivora.worker.writer",
    domain: "writing",
    scope: ["copy"],
    skills: [{ id: "aivora.skill.press-kit", version: "1.0.0", sha256: DIGEST }],
    tools: ["aivora.tool.artifact.write"],
    capabilities: { "fs.write": ["copy"] },
    ...overrides,
  }
}

/** One team manifest that satisfies S2 in full; each case overrides one field of it. */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    director: {
      agentId: DIRECTOR_AGENT_ID,
      capabilityId: "aivora.director.delegate",
      permissions: {},
      directive: { id: "aivora.skill.director-agency", version: "1.0.0", sha256: DIGEST },
    },
    workers: [worker()],
    ...overrides,
  }
}

function expectTeam(load: TeamLoad): Team {
  if (!load.ok) throw new Error(`expected a team, got a refusal: ${load.refusal.message}`)
  return load.team
}

function expectRefused(load: TeamLoad): TeamRefusal {
  if (load.ok) throw new Error("expected a refusal, got a team")
  return load.refusal
}

function read(input: unknown, ids?: readonly string[]): TeamLoad {
  return readTeamManifest(input, { capabilities: registryWith(ids), root: ROOT })
}

describe("the committed roster is a team, as data", () => {
  const team = expectTeam(loadAgencyTeam({ capabilities: registryWith(), root: ROOT }))

  it("holds three workers, each with a marketing-agency domain and at least one skill", () => {
    expect(team.workers.map((entry) => entry.id)).toEqual([
      "aivora.worker.research",
      "aivora.worker.reviewer",
      "aivora.worker.writer",
    ])
    expect(team.workers.map((entry) => entry.domain)).toEqual(["research", "review", "writing"])
    for (const entry of team.workers) {
      expect(entry.skills.length).toBeGreaterThan(0)
      expect(entry.scope.length).toBeGreaterThan(0)
    }
  })

  it("bounds each worker to the surfaces of its own domain", () => {
    const research = team.worker("aivora.worker.research")
    const writer = team.worker("aivora.worker.writer")
    const reviewer = team.worker("aivora.worker.reviewer")

    expect(research?.scope).toEqual(["research"])
    expect(research?.tools).toEqual([
      "aivora.tool.browser.navigate",
      "aivora.tool.browser.read-text",
      "aivora.tool.browser.click",
      "aivora.tool.browser.type",
    ])
    expect(writer?.scope).toEqual(["research", "copy"])
    expect(writer?.capabilities["fs.write"]).toEqual(["copy"])
    expect(writer?.tools).toEqual(["aivora.tool.artifact.write"])
    // The reviewer calls no tool at all and holds read-only breadth over what it reviews.
    expect(reviewer?.tools).toEqual([])
    expect(reviewer?.capabilities["fs.read"]).toEqual(["research", "copy"])
    expect(reviewer?.capabilities["fs.write"]).toEqual(["reviews"])
    expect(team.worker("aivora.worker.unknown")).toBeUndefined()
  })

  it("records the director's grant as data: one tool capability and no permissions", () => {
    expect(team.director).toEqual({
      agentId: "aivora.director.agency",
      capabilityId: "aivora.director.delegate",
      permissions: {},
      // S1: the instructions are data too, pinned by the digest of their exact bytes (S3 b).
      directive: {
        id: "aivora.skill.director-agency",
        version: "1.0.0",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    })
  })

  it("hands back a team a caller cannot mutate", () => {
    expect(Object.isFrozen(team)).toBe(true)
    expect(Object.isFrozen(team.director)).toBe(true)
    expect(Object.isFrozen(team.workers)).toBe(true)
    expect(Object.isFrozen(team.workers[0])).toBe(true)
    expect(Object.isFrozen(team.workers[0]?.skills)).toBe(true)
  })

  it("refuses the roster when a capability it names is not registered", () => {
    const refusal = expectRefused(loadAgencyTeam({ capabilities: registryWith([]), root: ROOT }))

    expect(refusal.code).toBe("unregistered_capability")
  })
})

interface RefusalCase {
  readonly name: string
  readonly manifest: unknown
  readonly code: TeamRefusal["code"]
  readonly field: string
}

const refusals: readonly RefusalCase[] = [
  {
    name: "a worker without a domain",
    manifest: manifest({ workers: [{ ...worker(), domain: undefined }] }),
    code: "invalid_worker",
    field: "workers.0.domain",
  },
  {
    name: "a domain outside the closed enum",
    manifest: manifest({ workers: [worker({ domain: "growth" })] }),
    code: "invalid_worker",
    field: "workers.0.domain",
  },
  {
    name: "a worker with a field S2 does not declare",
    manifest: manifest({ workers: [worker({ prompt: "you are a copywriter" })] }),
    code: "invalid_worker",
    field: "workers.0.prompt",
  },
  {
    name: "an id that is not reverse-DNS",
    manifest: manifest({ workers: [worker({ id: "Writer" })] }),
    code: "invalid_worker",
    field: "workers.0.id",
  },
  {
    name: "an empty scope",
    manifest: manifest({ workers: [worker({ scope: [] })] }),
    code: "invalid_worker",
    field: "workers.0.scope",
  },
  {
    name: "a skill pin that is not a sha256",
    manifest: manifest({
      workers: [
        worker({ skills: [{ id: "aivora.skill.press-kit", version: "1.0.0", sha256: "abc" }] }),
      ],
    }),
    code: "invalid_worker",
    field: "workers.0.skills.0.sha256",
  },
  {
    name: "a permission that is not §1.2-shaped",
    manifest: manifest({ workers: [worker({ capabilities: { "fs.write": "copy/**" } })] }),
    code: "invalid_worker",
    field: "workers.0.capabilities.fs.write",
  },
  {
    name: "a declared permission that reaches outside the worker's scope",
    manifest: manifest({ workers: [worker({ capabilities: { "fs.write": ["research"] } })] }),
    code: "invalid_worker",
    field: "workers.0.capabilities.fs.write",
  },
  {
    name: "two workers with the same id",
    manifest: manifest({ workers: [worker(), worker({ domain: "review" })] }),
    code: "duplicate_worker",
    field: "workers.1.id",
  },
  {
    name: "a scope that climbs out of the workspace root",
    manifest: manifest({ workers: [worker({ scope: ["../secrets"] })] }),
    code: "scope_outside_root",
    field: "workers.0.scope.0",
  },
  {
    name: "an absolute scope",
    manifest: manifest({ workers: [worker({ scope: ["/etc"] })] }),
    code: "scope_outside_root",
    field: "workers.0.scope.0",
  },
  {
    name: "a `**` scope",
    manifest: manifest({ workers: [worker({ scope: ["copy/**"] })] }),
    code: "unsafe_scope",
    field: "workers.0.scope.0",
  },
  {
    name: "a tool that is not registered",
    manifest: manifest({ workers: [worker({ tools: ["aivora.tool.publish"] })] }),
    code: "unregistered_capability",
    field: "workers.0.tools.0",
  },
  {
    name: "a skill that is not registered",
    manifest: manifest({
      workers: [
        worker({ skills: [{ id: "aivora.skill.ghost", version: "1.0.0", sha256: DIGEST }] }),
      ],
    }),
    code: "unregistered_capability",
    field: "workers.0.skills.0.id",
  },
  {
    name: "a director with a permission",
    manifest: manifest({
      director: {
        agentId: DIRECTOR_AGENT_ID,
        capabilityId: "aivora.director.delegate",
        permissions: { "fs.write": ["copy"] },
        directive: { id: "aivora.skill.director-agency", version: "1.0.0", sha256: DIGEST },
      },
    }),
    code: "invalid_director_grant",
    field: "director.permissions",
  },
  {
    name: "a director whose one tool is not the delegation capability",
    manifest: manifest({
      director: {
        agentId: DIRECTOR_AGENT_ID,
        capabilityId: "aivora.tool.artifact.write",
        permissions: {},
        directive: { id: "aivora.skill.director-agency", version: "1.0.0", sha256: DIGEST },
      },
    }),
    code: "invalid_director_grant",
    field: "director.capabilityId",
  },
  {
    name: "a director without a directive",
    manifest: manifest({
      director: {
        agentId: DIRECTOR_AGENT_ID,
        capabilityId: "aivora.director.delegate",
        permissions: {},
      },
    }),
    code: "invalid_director_grant",
    field: "director.directive",
  },
  {
    name: "a director directive whose pin is not a sha256",
    manifest: manifest({
      director: {
        agentId: DIRECTOR_AGENT_ID,
        capabilityId: "aivora.director.delegate",
        permissions: {},
        directive: { id: "aivora.skill.director-agency", version: "1.0.0", sha256: "abc" },
      },
    }),
    code: "invalid_director_grant",
    field: "director.directive.sha256",
  },
  {
    name: "a director directive that is not registered",
    manifest: manifest({
      director: {
        agentId: DIRECTOR_AGENT_ID,
        capabilityId: "aivora.director.delegate",
        permissions: {},
        directive: { id: "aivora.skill.ghost", version: "1.0.0", sha256: DIGEST },
      },
    }),
    code: "unregistered_capability",
    field: "director.directive.id",
  },
  {
    name: "a director entry that declares its own tools",
    manifest: manifest({
      director: {
        agentId: DIRECTOR_AGENT_ID,
        capabilityId: "aivora.director.delegate",
        permissions: {},
        directive: { id: "aivora.skill.director-agency", version: "1.0.0", sha256: DIGEST },
        tools: ["aivora.director.delegate", "aivora.tool.artifact.write"],
      },
    }),
    code: "invalid_director_grant",
    field: "director.tools",
  },
  {
    name: "a manifest without a director",
    manifest: { workers: [worker()] },
    code: "invalid_team",
    field: "director",
  },
  {
    name: "a manifest without workers",
    manifest: manifest({ workers: [] }),
    code: "invalid_team",
    field: "workers",
  },
  {
    name: "a manifest that is not an object",
    manifest: null,
    code: "invalid_team",
    field: "manifest",
  },
]

describe("the team reader refuses a manifest it cannot check", () => {
  it.each(refusals)("$name", ({ manifest: input, code, field }) => {
    const refusal = expectRefused(read(input))

    expect(refusal.code).toBe(code)
    expect(refusal.field).toBe(field)
    expect(refusal.message).toContain(field)
  })

  it("echoes no manifest value in the refusal", () => {
    const secret = "sk-live-5f1c2b-do-not-log"

    const refusal = expectRefused(
      read(manifest({ workers: [worker({ capabilities: { secrets: secret } })] })),
    )

    expect(refusal.field).toBe("workers.0.capabilities.secrets")
    expect(refusal.message).not.toContain(secret)
  })
})

describe("the director's grant is handed out only as S1 states it", () => {
  it("grants exactly the delegation tool and nothing else", () => {
    const team = expectTeam(loadAgencyTeam({ capabilities: registryWith(), root: ROOT }))
    const registry = registryWith()

    const grant = directorGrant(team, registry)

    expect(grant.ok).toBe(true)
    if (!grant.ok) return
    expect(grant.grant.tools).toEqual(["aivora.director.delegate"])
    expect(grant.grant.capability.manifest.id).toBe("aivora.director.delegate")
    expect(grant.grant.capability.manifest.permissions).toEqual({})
  })

  it("refuses when the director capability is not registered", () => {
    const team = expectTeam(loadAgencyTeam({ capabilities: registryWith(), root: ROOT }))

    const grant = directorGrant(team, registryWith(SKILL_IDS))

    expect(grant.ok).toBe(false)
    if (grant.ok) return
    expect(grant.refusal.code).toBe("invalid_director_grant")
    expect(grant.refusal.field).toBe("director.capabilityId")
  })

  it("refuses a registered director capability that declares a permission", () => {
    const team = expectTeam(loadAgencyTeam({ capabilities: registryWith(), root: ROOT }))
    const registry = createCapabilityRegistry()
    const widened = { ...capabilityManifest("aivora.director.delegate"), permissions: { ui: true } }
    expect(registry.register(widened).ok).toBe(true)

    const grant = directorGrant(team, registry)

    expect(grant.ok).toBe(false)
    if (grant.ok) return
    expect(grant.refusal.code).toBe("invalid_director_grant")
    expect(grant.refusal.field).toBe("capability.permissions")
  })
})
