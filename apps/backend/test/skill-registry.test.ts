import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { SkillRefusal } from "@aivora/contracts"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AGENCY_SKILL_CATALOG, loadAgencySkills, readSkillCatalog } from "../src/agency-skills.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { type CapabilityRegistry, createCapabilityRegistry } from "../src/capability-registry.ts"
import { createSkillRegistry, type SkillRegistry } from "../src/skill-registry.ts"
import {
  loadAgencyTeam,
  loadAgencyTeamVerified,
  type Team,
  verifyTeamSkills,
} from "../src/team-manifest.ts"

/**
 * S3 / S7 A6 / T10: a skill is a document plus a declared capability, and the harness measures it.
 *
 * Every case goes through the public surface — `register`, `load`, `list`, `readSkillCatalog`,
 * `loadAgencySkills`, `verifyTeamSkills` and `loadAgencyTeamVerified` — so what is asserted is what
 * a caller sees: which refusal code stops a load, which digests it names, whether a document was
 * handed over, and what the append-only audit holds afterwards.
 *
 * Skill documents are created in a fresh system temp directory and removed in `afterAll`: a test
 * that tampered with a committed document would leave the repository altered for every other test.
 */

/** The repository root: `apps/backend/test` is three levels down from it. */
const ROOT = path.resolve(import.meta.dirname, "../../..")

/** The `sha256` of "test", for the tool capabilities the roster names. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

/** The tool and director capabilities the roster names; the three skills come from the catalog. */
const TOOL_IDS = [
  "aivora.director.delegate",
  "aivora.tool.artifact.write",
  "aivora.tool.browser.navigate",
  "aivora.tool.browser.read-text",
  "aivora.tool.browser.click",
  "aivora.tool.browser.type",
]

let scratch = ""

function sha256Of(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function documentAt(name: string, text: string): Promise<string> {
  await writeFile(path.join(scratch, name), text, "utf8")
  return name
}

/** A skill registry rooted in the temp directory, with the audit and §1 registry kept for asserts. */
function scratchWorkspace(): {
  skills: SkillRegistry
  audit: AuditLog
  capabilities: CapabilityRegistry
} {
  const audit = createAuditLog({ now: () => Date.parse("2026-05-01T09:00:00.000Z") })
  const capabilities = createCapabilityRegistry()
  const skills = createSkillRegistry({ root: scratch, audit, capabilities })
  return { skills, audit, capabilities }
}

/** A capability registry holding the non-skill capabilities the committed roster names. */
function toolRegistry(): CapabilityRegistry {
  const registry = createCapabilityRegistry()
  for (const id of TOOL_IDS) {
    const kind = id.includes(".skill.") ? "skill" : "tool"
    const registered = registry.register({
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
    })
    if (!registered.ok) throw new Error(`fixture manifest refused: ${registered.refusal.message}`)
  }
  return registry
}

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "aivora-skill-registry-"))
})

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true })
})

describe("a registered skill loads the document it was registered with", () => {
  it("computes the digest itself and hands the exact bytes back on load", async () => {
    const { skills, capabilities } = scratchWorkspace()
    const text = "# Brief\n\nResearch the market in three passes.\n"
    const document = await documentAt("registered.md", text)
    const onDisk = await readFile(path.join(scratch, document))

    const registration = await skills.register({
      id: "aivora.skill.scratch-brief",
      version: "1.0.0",
      document,
    })

    expect(registration.ok).toBe(true)
    if (!registration.ok) return
    // S3 b: the harness measured the bytes; nothing in the request carried a digest.
    expect(registration.skill.sha256).toBe(sha256Of(onDisk))
    expect(registration.skill.document).toBe(document)
    expect(registration.skill.bytes).toBe(onDisk.length)

    const load = await skills.load({ id: "aivora.skill.scratch-brief" })

    expect(load.ok).toBe(true)
    if (!load.ok) return
    expect(load.document.text).toBe(onDisk.toString("utf8"))
    expect(load.document.sha256).toBe(sha256Of(onDisk))
    expect(load.document.version).toBe("1.0.0")

    // S3 a: the same registry holds the declaration, kind skill and runtime none.
    const declared = capabilities.get("aivora.skill.scratch-brief")
    expect(declared?.manifest.kind).toBe("skill")
    expect(declared?.manifest.runtime).toBe("none")
    expect(declared?.manifest.integrity.sha256).toBe(sha256Of(onDisk))
    expect(declared?.manifest.permissions["agent.context"]?.maxBytes).toBe(onDisk.length)
    expect(declared?.state).toBe("discovered")
  })

  it("audits the load with the digest it verified and never the document text", async () => {
    const { skills, audit } = scratchWorkspace()
    const marker = "document-marker-2f7c1b-do-not-log"
    const document = await documentAt("audited.md", `# Audited\n\n${marker}\n`)

    await skills.register({ id: "aivora.skill.audited", version: "1.0.0", document })
    const load = await skills.load({ id: "aivora.skill.audited" })

    expect(load.ok).toBe(true)
    const records = audit.records().filter((record) => record.event === "skill.load")
    expect(records).toHaveLength(1)
    const [record] = records
    expect(record).toMatchObject({
      event: "skill.load",
      id: "aivora.skill.audited",
      version: "1.0.0",
      result: "loaded",
      reason: "verified",
    })
    expect(JSON.stringify(record)).not.toContain(marker)
    expect((record as unknown as { sha256: string }).sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it("hands out the same document on two loads of the same untouched file", async () => {
    const { skills } = scratchWorkspace()
    const document = await documentAt("stable.md", "# Stable\n\nOne paragraph, unchanging.\n")
    await skills.register({ id: "aivora.skill.stable", version: "1.0.0", document })

    const first = await skills.load({ id: "aivora.skill.stable" })
    const second = await skills.load({ id: "aivora.skill.stable" })

    expect(first).toEqual(second)
    expect(first.ok).toBe(true)
  })
})

describe("a load is verified before it is handed to anyone", () => {
  it("refuses a document whose bytes no longer hash to the registered digest", async () => {
    const { skills, audit, capabilities } = scratchWorkspace()
    const id = "aivora.skill.tampered"
    const marker = "tampered-text-marker-9a3e07"
    const document = await documentAt("tampered.md", "# Original\n\nThe market grew 12%.\n")
    const registeredBytes = await readFile(path.join(scratch, document))

    await skills.register({ id, version: "1.0.0", document })
    // One byte: the `1` of `12%` becomes a `2`, and nothing else changes.
    const tampered = registeredBytes.toString("utf8").replace("12%", "22%")
    await writeFile(path.join(scratch, document), `${tampered}${marker}`, "utf8")
    const tamperedBytes = await readFile(path.join(scratch, document))

    const load = await skills.load({ id })

    expect(load.ok).toBe(false)
    if (load.ok) return
    expect(load.refusal.code).toBe("digest_mismatch")
    expect(load.refusal.id).toBe(id)
    expect(load.refusal.field).toBe("sha256")
    expect(load.refusal.expectedSha256).toBe(sha256Of(registeredBytes))
    expect(load.refusal.observedSha256).toBe(sha256Of(tamperedBytes))
    // S3 c: legible — the id and both digests, and never the bytes themselves.
    expect(load.refusal.message).toContain(id)
    expect(load.refusal.message).toContain(sha256Of(registeredBytes))
    expect(load.refusal.message).toContain(sha256Of(tamperedBytes))
    expect(JSON.stringify(load)).not.toContain(marker)

    const refused = audit
      .records()
      .filter((record) => record.event === "skill.load")
      .at(-1)
    expect(refused).toMatchObject({
      event: "skill.load",
      id,
      result: "refused",
      reason: "digest_mismatch",
      sha256: sha256Of(registeredBytes),
    })
    // §1.3/S3 c: the lifecycle records `failed` with reason `digest_mismatch`.
    expect(capabilities.get(id)?.state).toBe("failed")
    const transition = audit
      .records()
      .filter((record) => record.event === "capability.transition")
      .at(-1)
    expect(transition).toMatchObject({
      id,
      to: "failed",
      actor: "harness",
      reason: "digest_mismatch",
      result: "accepted",
    })
  })

  it("never substitutes an earlier load's bytes after the document changed", async () => {
    const { skills } = scratchWorkspace()
    const document = await documentAt("cached.md", "# First\n\nA paragraph.\n")
    await skills.register({ id: "aivora.skill.cached", version: "1.0.0", document })
    const before = await skills.load({ id: "aivora.skill.cached" })
    expect(before.ok).toBe(true)

    await writeFile(path.join(scratch, document), "# First\n\nA paragraph!\n", "utf8")
    const after = await skills.load({ id: "aivora.skill.cached" })

    expect(after.ok).toBe(false)
    if (after.ok) return
    expect(after.refusal.code).toBe("digest_mismatch")
  })

  it("refuses a load of an id it never registered, and records nothing", async () => {
    const { skills, audit } = scratchWorkspace()

    const load = await skills.load({ id: "aivora.skill.ghost" })

    expect(load.ok).toBe(false)
    if (load.ok) return
    expect(load.refusal.code).toBe("unknown_skill")
    expect(load.refusal.id).toBe("aivora.skill.ghost")
    expect(load.refusal.field).toBe("id")
    expect(audit.records()).toHaveLength(0)
  })

  it("refuses a load whose pin names another version of the registered skill", async () => {
    const { skills } = scratchWorkspace()
    const document = await documentAt("versioned.md", "# Versioned\n\nv1.\n")
    await skills.register({ id: "aivora.skill.versioned", version: "1.0.0", document })

    const load = await skills.load({ id: "aivora.skill.versioned", version: "2.0.0" })

    expect(load.ok).toBe(false)
    if (load.ok) return
    expect(load.refusal.code).toBe("version_mismatch")
    expect(load.refusal.field).toBe("version")
  })
})

describe("registration refuses a skill it cannot measure", () => {
  interface RegistrationRefusalCase {
    readonly name: string
    readonly request: unknown
    readonly code: SkillRefusal["code"]
    readonly field: string
  }

  const cases: readonly RegistrationRefusalCase[] = [
    {
      name: "a document that climbs out of the root",
      request: { id: "aivora.skill.escape", version: "1.0.0", document: "../secrets/SKILL.md" },
      code: "unsafe_document_path",
      field: "document",
    },
    {
      name: "an absolute document path",
      request: { id: "aivora.skill.absolute", version: "1.0.0", document: "/etc/passwd" },
      code: "unsafe_document_path",
      field: "document",
    },
    {
      name: "a document that is not on disk",
      request: { id: "aivora.skill.missing", version: "1.0.0", document: "missing.md" },
      code: "missing_document",
      field: "document",
    },
    {
      name: "an id that is not reverse-DNS",
      request: { id: "Brief", version: "1.0.0", document: "registered.md" },
      code: "invalid_skill",
      field: "id",
    },
    {
      name: "a version that is not semver",
      request: { id: "aivora.skill.badversion", version: "one", document: "registered.md" },
      code: "invalid_skill",
      field: "version",
    },
    {
      name: "a request that is not an object",
      request: "aivora.skill.notanobject",
      code: "invalid_skill",
      field: "skill",
    },
  ]

  it.each(cases)("$name", async ({ request, code, field }) => {
    const { skills } = scratchWorkspace()

    const registration = await skills.register(request)

    expect(registration.ok).toBe(false)
    if (registration.ok) return
    expect(registration.refusal.code).toBe(code)
    expect(registration.refusal.field).toBe(field)
    expect(registration.refusal.message).toContain(field)
    expect(skills.list()).toHaveLength(0)
  })

  it("refuses to register the same id twice", async () => {
    const { skills } = scratchWorkspace()
    const document = await documentAt("twice.md", "# Twice\n\nOnce.\n")
    const request = { id: "aivora.skill.twice", version: "1.0.0", document }
    await skills.register(request)

    const second = await skills.register(request)

    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.refusal.code).toBe("duplicate_skill")
    expect(second.refusal.field).toBe("id")
  })
})

describe("the committed roster's pins are the committed documents", () => {
  it("names one document per skill, and no document twice", () => {
    const catalog = readSkillCatalog(AGENCY_SKILL_CATALOG)

    expect(catalog.ok).toBe(true)
    if (!catalog.ok) return
    // One document per worker, plus the director's own directive (S1): the catalog names every
    // committed document, and the roster is what pins the bytes each holder may load.
    expect(catalog.skills.map((entry) => entry.id)).toEqual([
      "aivora.skill.market-brief",
      "aivora.skill.press-kit",
      "aivora.skill.review-checklist",
      "aivora.skill.director-agency",
    ])
    for (const entry of catalog.skills) {
      expect(entry.document.startsWith("apps/backend/src/skills/")).toBe(true)
      expect(entry.version).toBe("1.0.0")
    }
  })

  it("verifies every roster pin against the document it was computed from", async () => {
    const capabilities = toolRegistry()
    const agency = await loadAgencySkills({
      root: ROOT,
      audit: createAuditLog(),
      capabilities,
    })

    expect(agency.ok).toBe(true)
    if (!agency.ok) return

    const loaded = await loadAgencyTeamVerified({ capabilities, skills: agency.skills, root: ROOT })

    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    const shape = loadAgencyTeam({ capabilities, root: ROOT })
    if (!shape.ok) throw new Error(`the roster was refused: ${shape.refusal.message}`)

    for (const worker of shape.team.workers) {
      expect(worker.skills.length).toBe(1)
      for (const pin of worker.skills) {
        expect(agency.skills.get(pin.id)?.sha256).toBe(pin.sha256)
        expect(agency.skills.get(pin.id)?.version).toBe(pin.version)
      }
    }
    expect(loaded.documents).toHaveLength(3)
    expect(loaded.documents.map((entry) => entry.id).sort()).toEqual(
      shape.team.workers.flatMap((worker) => worker.skills.map((pin) => pin.id)).sort(),
    )
  })

  it("refuses at load time when a roster pin disagrees with the document", async () => {
    const catalog = readSkillCatalog(AGENCY_SKILL_CATALOG)
    if (!catalog.ok) throw new Error(catalog.refusal.message)

    // The committed documents, copied beside a single altered byte, so the roster's pin and the
    // bytes on disk disagree exactly the way a tampered repository would make them disagree.
    const audit = createAuditLog()
    const capabilities = toolRegistry()
    const skills = createSkillRegistry({ root: scratch, audit, capabilities })
    for (const entry of catalog.skills) {
      const committed = await readFile(path.join(ROOT, entry.document), "utf8")
      const altered = entry.id === "aivora.skill.market-brief" ? `${committed}\nextra\n` : committed
      const document = await documentAt(`${entry.id}.md`, altered)
      const registered = await skills.register({
        id: entry.id,
        version: entry.version,
        document,
      })
      if (!registered.ok) throw new Error(registered.refusal.message)
    }

    const shape = loadAgencyTeam({ capabilities, root: ROOT })
    if (!shape.ok) throw new Error(`the roster was refused: ${shape.refusal.message}`)
    const team: Team = shape.team
    const researchIndex = team.workers.findIndex((w) => w.id === "aivora.worker.research")
    const pin = team.workers[researchIndex]?.skills[0]

    const check = await verifyTeamSkills(team, skills)

    expect(check.ok).toBe(false)
    if (check.ok) return
    expect(check.refusal.code).toBe("digest_mismatch")
    expect(check.refusal.id).toBe("aivora.skill.market-brief")
    expect(check.refusal.field).toBe(`workers.${researchIndex}.skills.0.sha256`)
    expect(check.refusal.expectedSha256).toBe(pin?.sha256)
    expect(check.refusal.observedSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(check.refusal.observedSha256).not.toBe(pin?.sha256)
  })

  it("refuses the verified load when the roster itself is not a team", async () => {
    const agency = await loadAgencySkills({ root: ROOT, audit: createAuditLog() })
    if (!agency.ok) throw new Error(agency.refusal.message)

    const loaded = await loadAgencyTeamVerified({
      capabilities: createCapabilityRegistry(),
      skills: agency.skills,
      root: ROOT,
    })

    expect(loaded.ok).toBe(false)
    if (loaded.ok) return
    expect(loaded.stage).toBe("manifest")
    expect(loaded.refusal.code).toBe("unregistered_capability")
  })
})
