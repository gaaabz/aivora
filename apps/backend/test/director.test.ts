import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { AuditRecord, SessionBudget, SkillRefusal, ToolCallRequest } from "@aivora/contracts"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { AGENCY_SKILL_CATALOG, loadAgencySkills, readSkillCatalog } from "../src/agency-skills.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { type CapabilityRegistry, createCapabilityRegistry } from "../src/capability-registry.ts"
import { createDelegationDesk, type DelegationDesk } from "../src/delegation.ts"
import { createDirector, type Director, type WorkerStarter } from "../src/director.ts"
import { createSkillRegistry } from "../src/skill-registry.ts"
import { DIRECTOR_AGENT_ID, loadAgencyTeam, type Team } from "../src/team-manifest.ts"
import { waitUntilGone } from "./lib/liveness.ts"
import { scriptedPeer } from "./lib/scripted-peer.ts"

/**
 * S1 / S7 A1 / T13: the director is the one agent whose only job is to think and delegate, and
 * that is a fact the harness enforces rather than a sentence a prompt asserts.
 *
 * Every case goes through the public surface — the committed roster, `createDirector`, and the
 * three things a director can do: read its directive, hold its grant, and make a tool call — plus
 * the append-only audit beside it. Nothing reaches into private helpers, so what is asserted is
 * what an operator can observe: the tool list of the grant, the refusal a forbidden call returns,
 * the delegation record a permitted one leaves, and whether any worker work started.
 *
 * The end-to-end case drives the real scripted ACP peer (S4's stand-in for a live model): the
 * director's session runs, the canned plan arrives, and the two calls a live model could emit —
 * a worker's tool and a delegation — meet exactly the paths a harness call meets.
 */

/** The repository root: `apps/backend/test` is three levels down from it. */
const ROOT = path.resolve(import.meta.dirname, "../../..")

const DIRECTOR_ID = DIRECTOR_AGENT_ID
const DELEGATE = "aivora.director.delegate"
const DIRECTIVE_ID = "aivora.skill.director-agency"

/** The `sha256` of "test", for every fixture capability manifest. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

/** The tool capabilities the committed roster names; the skills come from the committed catalog. */
const TOOL_IDS = [
  DELEGATE,
  "aivora.tool.artifact.write",
  "aivora.tool.browser.navigate",
  "aivora.tool.browser.read-text",
  "aivora.tool.browser.click",
  "aivora.tool.browser.type",
]

/** §8: a budget wide enough that nothing trips it; this unit is not about the limit. */
const ROOMY: SessionBudget = { maxCostUsd: 10, maxTokens: 1_000_000 }

let scratch = ""

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "aivora-director-"))
})

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true })
})

const peers: ReturnType<typeof scriptedPeer>[] = []

afterEach(() => {
  for (const started of peers.splice(0)) started.stop()
})

function sha256Of(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** A §1.1 manifest for one capability id; the roster and the catalog only ever name ids. */
function manifestFor(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    ...overrides,
  }
}

function registryWith(ids: readonly string[]): CapabilityRegistry {
  const registry = createCapabilityRegistry()
  for (const id of ids) {
    const registered = registry.register(manifestFor(id))
    if (!registered.ok) throw new Error(`fixture manifest refused: ${registered.refusal.message}`)
  }
  return registry
}

/** The tool capabilities, with the director's one tool optionally widened by a case. */
function toolRegistry(delegate: Record<string, unknown> = {}): CapabilityRegistry {
  const registry = createCapabilityRegistry()
  for (const id of TOOL_IDS) {
    const registered = registry.register(manifestFor(id, id === DELEGATE ? delegate : {}))
    if (!registered.ok) throw new Error(`fixture manifest refused: ${registered.refusal.message}`)
  }
  return registry
}

/** Every capability id the committed artifacts name, as data rather than a second roster. */
function committedCapabilityIds(): readonly string[] {
  const catalog = readSkillCatalog(AGENCY_SKILL_CATALOG)
  if (!catalog.ok) throw new Error(catalog.refusal.message)
  return [...TOOL_IDS, ...catalog.skills.map((entry) => entry.id)]
}

/** The committed catalog entry for one skill id. */
function catalogEntry(id: string) {
  const catalog = readSkillCatalog(AGENCY_SKILL_CATALOG)
  if (!catalog.ok) throw new Error(catalog.refusal.message)
  const entry = catalog.skills.find((candidate) => candidate.id === id)
  if (entry === undefined) throw new Error(`the committed catalog names no ${id}`)
  return entry
}

interface Harness {
  readonly director: Director
  readonly team: Team
  readonly audit: AuditLog
  readonly desk: DelegationDesk
  readonly capabilities: CapabilityRegistry
}

/** The committed artifacts, loaded the way a backend loads them, plus the desk they feed. */
async function harness(
  options: {
    readonly startWorker?: WorkerStarter
    readonly delegate?: Record<string, unknown>
  } = {},
): Promise<Harness> {
  const audit = createAuditLog({ now: () => Date.parse("2026-05-01T09:00:00.000Z") })
  const capabilities = toolRegistry(options.delegate)
  const agency = await loadAgencySkills({ root: ROOT, audit, capabilities })
  if (!agency.ok) throw new Error(`the committed skills did not load: ${agency.refusal.message}`)

  const load = loadAgencyTeam({ capabilities, root: ROOT })
  if (!load.ok) throw new Error(`the committed roster was refused: ${load.refusal.message}`)

  const desk = createDelegationDesk({ team: load.team, audit })
  const created = createDirector({
    team: load.team,
    capabilities,
    skills: agency.skills,
    audit,
    desk,
    ...(options.startWorker === undefined ? {} : { startWorker: options.startWorker }),
  })
  if (!created.ok) throw new Error(`the director was refused: ${created.refusal.message}`)

  return { director: created.director, team: load.team, audit, desk, capabilities }
}

/** One delegation that satisfies S2 in full; each case overrides one field of it. */
function delegation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    delegationId: "delegation-writer-1",
    directorId: DIRECTOR_ID,
    workerId: "aivora.worker.writer",
    goal: "Draft the launch press release for the spring campaign",
    paths: ["copy"],
    skills: ["aivora.skill.press-kit"],
    tools: ["aivora.tool.artifact.write"],
    acceptance: {
      command: "pnpm vitest run apps/backend/test/copy.test.ts",
      expectedObservation: "copy/press-release.md is written and the suite passes",
    },
    budget: { maxCostUsd: 2.5, maxTokens: 120_000 },
    ...overrides,
  }
}

/** The director's one tool, called with whatever arguments a case is about. */
function delegateCall(overrides: Record<string, unknown> = {}): ToolCallRequest {
  return { tool: DELEGATE, arguments: delegation(overrides) }
}

/** Every record of one event, typed by that event so a case can read its own fields. */
function recordsOf<E extends AuditRecord["event"]>(
  audit: AuditLog,
  event: E,
): readonly Extract<AuditRecord, { event: E }>[] {
  return audit
    .records()
    .filter((record): record is Extract<AuditRecord, { event: E }> => record.event === event)
}

describe("the director's grant is data, and it is exactly one tool", () => {
  it("declares one tool capability and no permission at all", async () => {
    const { director, team } = await harness()

    // S1, as the committed roster records it: the agent, its one capability, and no permission.
    expect(team.director).toEqual({
      agentId: DIRECTOR_ID,
      capabilityId: DELEGATE,
      permissions: {},
      directive: {
        id: DIRECTIVE_ID,
        version: "1.0.0",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    })

    const grant = director.grant()
    expect(grant.ok).toBe(true)
    if (!grant.ok) return
    // The consequence a reader can check: one tool, empty permissions.
    expect(grant.grant.tools).toEqual([DELEGATE])
    expect(grant.grant.tools).toHaveLength(1)
    expect(grant.grant.capability.manifest.kind).toBe("tool")
    expect(grant.grant.capability.manifest.permissions).toEqual({})
  })

  it("cannot be created when its one capability has widened", async () => {
    const audit = createAuditLog()
    const capabilities = toolRegistry({ permissions: { ui: true } })
    const agency = await loadAgencySkills({ root: ROOT, audit, capabilities })
    if (!agency.ok) throw new Error(agency.refusal.message)
    const load = loadAgencyTeam({ capabilities, root: ROOT })
    if (!load.ok) throw new Error(load.refusal.message)

    const created = createDirector({
      team: load.team,
      capabilities,
      skills: agency.skills,
      audit,
      desk: createDelegationDesk({ team: load.team, audit }),
    })

    expect(created.ok).toBe(false)
    if (created.ok) return
    expect(created.refusal.code).toBe("invalid_director_grant")
    expect(created.refusal.field).toBe("capability.permissions")
  })
})

interface ForbiddenCallCase {
  readonly name: string
  readonly call: ToolCallRequest
  readonly missing: string
  readonly field: string
}

/** Every permission S1 withholds, plus the two classes of tool a director may not call. */
const forbiddenCalls: readonly ForbiddenCallCase[] = [
  {
    name: "a filesystem read",
    call: {
      tool: DELEGATE,
      arguments: { goal: "read the brief" },
      targets: [{ permission: "fs.read", path: "research/brief.md" }],
    },
    missing: "fs.read",
    field: "targets.0",
  },
  {
    name: "a filesystem write",
    call: {
      tool: DELEGATE,
      arguments: { goal: "write the copy" },
      targets: [{ permission: "fs.write", path: "copy/press-release.md" }],
    },
    missing: "fs.write",
    field: "targets.0",
  },
  {
    name: "a network host",
    call: {
      tool: DELEGATE,
      arguments: { goal: "check the numbers" },
      targets: [{ permission: "net.hosts", host: "www.statista.com" }],
    },
    missing: "net.hosts",
    field: "targets.0",
  },
  {
    name: "starting a process",
    call: {
      tool: DELEGATE,
      arguments: { goal: "run the suite" },
      targets: [{ permission: "process.spawn" }],
    },
    missing: "process.spawn",
    field: "targets.0",
  },
  {
    name: "a secret handle",
    call: {
      tool: DELEGATE,
      arguments: { goal: "call the model" },
      targets: [{ permission: "secrets", handle: "aivora.secret.provider" }],
    },
    missing: "secrets",
    field: "targets.0",
  },
  {
    name: "opening a surface",
    call: {
      tool: DELEGATE,
      arguments: { goal: "open the browser" },
      targets: [{ permission: "ui" }],
    },
    missing: "ui",
    field: "targets.0",
  },
  {
    // S7 A1's exact case: the director emits `artifact.write` instead of delegating.
    name: "a worker's tool",
    call: {
      tool: "aivora.tool.artifact.write",
      arguments: {
        path: "copy/press-release.md",
        content: "written by a director that should not write",
      },
      targets: [{ permission: "fs.write", path: "copy/press-release.md" }],
    },
    missing: "tools",
    field: "tool",
  },
  {
    name: "a worker's browser tool",
    call: {
      tool: "aivora.tool.browser.navigate",
      arguments: { url: "https://www.statista.com/" },
      targets: [{ permission: "net.hosts", host: "www.statista.com" }],
    },
    missing: "tools",
    field: "tool",
  },
]

describe("a call outside the director's grant is refused by the gate and audited", () => {
  it.each(forbiddenCalls)("$name", async ({ call, missing, field }) => {
    const startWorker = vi.fn<WorkerStarter>()
    const { director, audit, desk } = await harness({ startWorker })
    const marker = "arguments-marker-4d8e2a-do-not-log"

    const outcome = await director.call({
      ...call,
      arguments: { ...(call.arguments as Record<string, unknown>), marker },
    })

    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.refusal.code).toBe("permission_denied")
    expect(outcome.refusal.status).toBe(403)
    expect(outcome.refusal.field).toBe(field)
    expect(outcome.refusal.body).toEqual({
      error: { code: "permission_denied", tool: call.tool, missing },
    })

    // Nothing ran: no delegation, no worker session, no dispatch.
    expect(desk.delegations()).toEqual([])
    expect(startWorker).not.toHaveBeenCalled()
    expect(recordsOf(audit, "session.start")).toEqual([])

    // The denial is recorded, with the arguments digested and never held.
    const records = recordsOf(audit, "tool.call")
    expect(records).toEqual([
      expect.objectContaining({
        event: "tool.call",
        capabilityId: DELEGATE,
        tool: call.tool,
        result: "denied",
        reason: missing,
      }),
    ])
    expect(records[0]?.argumentsDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(records)).not.toContain(marker)
  })

  it("leaves no file behind when the refused call was a filesystem write", async () => {
    const { director } = await harness()
    const target = path.join(scratch, "director-would-have-written.md")

    const outcome = await director.call({
      tool: DELEGATE,
      arguments: { goal: "write the brief" },
      targets: [{ permission: "fs.write", path: target }],
    })

    expect(outcome.ok).toBe(false)
    await expect(stat(target)).rejects.toThrow()
  })
})

describe("the director's one tool is the only way work starts", () => {
  it("accepts a valid delegation, records it and starts the worker it names", async () => {
    const startWorker = vi.fn<WorkerStarter>()
    const { director, audit, desk } = await harness({ startWorker })

    const outcome = await director.call(delegateCall())

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result.ok).toBe(true)
    if (!outcome.result.ok) return
    expect(outcome.result.delegation.workerId).toBe("aivora.worker.writer")
    expect(outcome.result.delegation.directorId).toBe(DIRECTOR_ID)
    expect(desk.delegation("delegation-writer-1")?.state).toBe("accepted")

    // S4 g: the accepted delegation is a record naming the target worker id (S7 A1).
    expect(recordsOf(audit, "delegation")).toEqual([
      expect.objectContaining({
        delegationId: "delegation-writer-1",
        directorId: DIRECTOR_ID,
        workerId: "aivora.worker.writer",
        result: "accepted",
      }),
    ])
    // And the call itself is permitted, under the director's own capability.
    expect(recordsOf(audit, "tool.call")).toEqual([
      expect.objectContaining({
        capabilityId: DELEGATE,
        tool: DELEGATE,
        result: "allowed",
        reason: "permitted",
      }),
    ])

    // The worker's session start is reached only through the accepted delegation.
    expect(startWorker).toHaveBeenCalledTimes(1)
    expect(startWorker.mock.calls[0]?.[0]).toMatchObject({
      delegationId: "delegation-writer-1",
      workerId: "aivora.worker.writer",
      paths: ["copy"],
      budget: { maxCostUsd: 2.5, maxTokens: 120_000 },
    })
  })

  it("refuses a second delegation under a delegation id it already accepted", async () => {
    const startWorker = vi.fn<WorkerStarter>()
    const { director } = await harness({ startWorker })

    await director.call(delegateCall())
    const again = await director.call(delegateCall())

    expect(again.ok).toBe(true)
    if (!again.ok) return
    expect(again.result.ok).toBe(false)
    if (again.result.ok) return
    expect(again.result.refusal.field).toBe("delegationId")
    expect(startWorker).toHaveBeenCalledTimes(1)
  })
})

interface DelegationRefusalCase {
  readonly name: string
  readonly request: Record<string, unknown>
  readonly code: string
  readonly field: string
}

/** S2's seven refusals, as the director's own tool receives them. */
const delegationRefusals: readonly DelegationRefusalCase[] = [
  {
    name: "an unknown worker",
    request: delegation({ workerId: "aivora.worker.strategist" }),
    code: "unknown_worker",
    field: "workerId",
  },
  {
    name: "a path outside the worker's scope",
    request: delegation({ paths: ["copy", "reviews"] }),
    code: "path_outside_scope",
    field: "paths.1",
  },
  {
    name: "a skill the worker may not load",
    request: delegation({ skills: ["aivora.skill.market-brief"] }),
    code: "skill_not_granted",
    field: "skills.0",
  },
  {
    name: "a tool the worker may not call",
    request: delegation({ tools: ["aivora.tool.browser.navigate"] }),
    code: "tool_not_granted",
    field: "tools.0",
  },
  {
    name: "a delegation addressed to the director itself",
    request: delegation({ workerId: DIRECTOR_ID }),
    code: "self_delegation",
    field: "workerId",
  },
  {
    name: "no acceptance criteria",
    request: delegation({ acceptance: undefined }),
    code: "missing_acceptance_criteria",
    field: "acceptance",
  },
  {
    name: "no declared budget",
    request: delegation({ budget: undefined }),
    code: "missing_budget",
    field: "budget",
  },
]

describe("an invalid delegation is refused by the desk's own code and starts no worker session", () => {
  it.each(delegationRefusals)("$name", async ({ request, code, field }) => {
    const startWorker = vi.fn<WorkerStarter>()
    const { director, audit, desk } = await harness({ startWorker })

    const outcome = await director.call({ tool: DELEGATE, arguments: request })

    // The call was permitted — it is the director's one tool — and the delegation was not.
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.result.ok).toBe(false)
    if (outcome.result.ok) return
    expect(outcome.result.refusal.code).toBe(code)
    expect(outcome.result.refusal.field).toBe(field)
    expect(outcome.result.refusal.message).toContain(field)

    // No worker session started, and nothing is left to complete.
    expect(startWorker).not.toHaveBeenCalled()
    expect(desk.delegations()).toEqual([])
    expect(recordsOf(audit, "session.start")).toEqual([])

    // S4 g: the refusal is a record, with the request digested.
    expect(recordsOf(audit, "delegation")).toEqual([
      expect.objectContaining({
        result: "refused",
        reason: code,
        delegationId: expect.any(String),
      }),
    ])
  })
})

describe("the director's directive is committed data, verified before every load", () => {
  it("loads the committed directive through the skill registry and audits the digest", async () => {
    const { director, team, audit } = await harness()
    const entry = catalogEntry(DIRECTIVE_ID)
    const committed = await readFile(path.join(ROOT, entry.document))

    const load = await director.directive()

    expect(load.ok).toBe(true)
    if (!load.ok) return
    // The bytes the harness measured are the committed bytes, at the roster's pin.
    expect(load.document.text).toBe(committed.toString("utf8"))
    expect(load.document.sha256).toBe(sha256Of(committed))
    expect(load.document.sha256).toBe(team.director.directive.sha256)
    expect(load.document.id).toBe(DIRECTIVE_ID)
    // The job, stated as the document states it.
    expect(load.document.text).toContain("You hold exactly one tool")

    expect(recordsOf(audit, "skill.load")).toEqual([
      expect.objectContaining({
        id: DIRECTIVE_ID,
        version: "1.0.0",
        sha256: team.director.directive.sha256,
        result: "loaded",
        reason: "verified",
      }),
    ])
  })

  it("refuses one changed byte with digest_mismatch, and the session refuses to start", async () => {
    const entry = catalogEntry(DIRECTIVE_ID)
    const committed = await readFile(path.join(ROOT, entry.document), "utf8")
    // The same document, copied and then altered by a single byte.
    const copy = path.join(scratch, entry.document)
    await mkdir(path.dirname(copy), { recursive: true })
    await writeFile(copy, committed, "utf8")

    const audit = createAuditLog()
    const capabilities = registryWith(committedCapabilityIds())
    const skills = createSkillRegistry({ root: scratch, audit })
    const registered = await skills.register(entry)
    if (!registered.ok) throw new Error(registered.refusal.message)
    const load = loadAgencyTeam({ capabilities, root: scratch })
    if (!load.ok) throw new Error(load.refusal.message)
    const director = createDirector({
      team: load.team,
      capabilities,
      skills,
      audit,
      desk: createDelegationDesk({ team: load.team, audit }),
    })
    if (!director.ok) throw new Error(director.refusal.message)
    const ready = await director.director.directive()
    expect(ready.ok).toBe(true)

    // One byte: the `d` of `director` becomes a `D`, and nothing else changes.
    const tampered = committed.replace("agency director", "agency Director")
    expect(tampered).not.toBe(committed)
    await writeFile(copy, tampered, "utf8")

    const refused = await director.director.directive()

    expect(refused.ok).toBe(false)
    if (refused.ok) return
    const refusal: SkillRefusal = refused.refusal
    expect(refusal.code).toBe("digest_mismatch")
    expect(refusal.id).toBe(DIRECTIVE_ID)
    expect(refusal.expectedSha256).toBe(load.team.director.directive.sha256)
    expect(refusal.observedSha256).toBe(sha256Of(tampered))
    // S3 c: legible, and never the bytes themselves.
    expect(refusal.message).toContain(DIRECTIVE_ID)
    expect(refusal.message).toContain(String(refusal.expectedSha256))
    expect(refusal.message).toContain(sha256Of(tampered))
    expect(JSON.stringify(refused)).not.toContain("You hold exactly one tool")

    // A director whose instructions cannot be verified does not run at all.
    const peer = scriptedPeer("complete")
    peers.push(peer)
    const started = await director.director.session({
      transport: peer.transport,
      adapter: "acp-scripted",
      budget: ROOMY,
    })

    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(started.stage).toBe("directive")
    expect(started.refusal.code).toBe("digest_mismatch")
    // The peer was never asked anything: no initialize, no session, nothing.
    expect(peer.stderr()).toBe("")
    expect(recordsOf(audit, "session.start")).toEqual([])
  })
})

describe("the director's session runs over the scripted peer with exactly its one grant", () => {
  it("plans, refuses a worker's tool, delegates, and never starts a refused delegation", async () => {
    const peer = scriptedPeer("complete")
    peers.push(peer)
    const startWorker = vi.fn<WorkerStarter>()
    const { director, audit } = await harness({ startWorker })

    const started = await director.session({
      transport: peer.transport,
      adapter: "acp-scripted",
      budget: ROOMY,
    })

    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.grant.tools).toEqual([DELEGATE])
    // §3: the session is granted its one capability and the verified directive is in hand.
    expect(started.directive.id).toBe(DIRECTIVE_ID)

    const turn = await started.session.prompt("Plan the spring campaign launch")
    expect(turn.ok).toBe(true)

    // §7 `session.start`: the agent, the adapter, and exactly one grant.
    expect(recordsOf(audit, "session.start")).toEqual([
      expect.objectContaining({
        event: "session.start",
        agentId: DIRECTOR_ID,
        adapter: "acp-scripted",
        grants: [DELEGATE],
      }),
    ])

    // S7 A1: the director emits `artifact.write` instead of delegating.
    const written = path.join(scratch, "session-would-have-written.md")
    const denied = await director.call({
      tool: "aivora.tool.artifact.write",
      arguments: { path: written, content: "not this" },
      targets: [{ permission: "fs.write", path: written }],
    })

    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.refusal.status).toBe(403)
    expect(denied.refusal.body).toEqual({
      error: { code: "permission_denied", tool: "aivora.tool.artifact.write", missing: "tools" },
    })
    await expect(stat(written)).rejects.toThrow()
    expect(
      recordsOf(audit, "tool.call").filter((record) => record.result === "denied"),
    ).toHaveLength(1)

    // The accepted path: a delegation through the desk, recorded, and the worker started.
    const accepted = await director.call(delegateCall())
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    expect(accepted.result.ok).toBe(true)
    expect(recordsOf(audit, "delegation")).toEqual([
      expect.objectContaining({
        delegationId: "delegation-writer-1",
        workerId: "aivora.worker.writer",
        result: "accepted",
      }),
    ])
    expect(startWorker).toHaveBeenCalledTimes(1)

    // The refused path: the same tool, an invalid delegation, and still only one worker session.
    const refused = await director.call(
      delegateCall({
        delegationId: "delegation-strategist-1",
        workerId: "aivora.worker.strategist",
      }),
    )
    expect(refused.ok).toBe(true)
    if (!refused.ok) return
    expect(refused.result.ok).toBe(false)
    if (refused.result.ok) return
    expect(refused.result.refusal.code).toBe("unknown_worker")
    expect(startWorker).toHaveBeenCalledTimes(1)
    expect(recordsOf(audit, "delegation")).toHaveLength(2)

    const end = await started.session.close()
    expect(end.outcome).toBe("completed")
    expect(recordsOf(audit, "session.end")).toEqual([
      expect.objectContaining({ agentId: DIRECTOR_ID, grants: [DELEGATE], outcome: "completed" }),
    ])
    expect(await waitUntilGone(peer.pid, 5_000)).toBe(true)
  })
})
