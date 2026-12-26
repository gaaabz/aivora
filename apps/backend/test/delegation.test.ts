import path from "node:path"
import type { CompletionRefusal, DelegationRefusal } from "@aivora/contracts"
import { describe, expect, it, vi } from "vitest"
import { createAuditLog } from "../src/audit-log.ts"
import { type CapabilityRegistry, createCapabilityRegistry } from "../src/capability-registry.ts"
import { createDelegationDesk } from "../src/delegation.ts"
import { runToolCall } from "../src/permission-gate.ts"
import { directorGrant, loadAgencyTeam, type Team } from "../src/team-manifest.ts"

/**
 * S2 / S7 A7 / T9: delegation is a checked operation, not a convention.
 *
 * Every case goes through the desk's public interface (`delegate`, `complete`, `delegations`) and
 * the append-only audit beside it, so what is asserted is the behaviour a caller sees: which code
 * a refusal carries, which field it names, whether a delegation survives to be completed, and what
 * the log holds. Nothing reaches into private helpers.
 */

const ROOT = path.resolve(import.meta.dirname, "../../..")
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
const DIRECTOR_ID = "aivora.director.agency"

/** The capability ids the roster references: registered here so the team loads. */
const CAPABILITIES = [
  "aivora.skill.market-brief",
  "aivora.skill.press-kit",
  "aivora.skill.review-checklist",
  "aivora.skill.director-agency",
  "aivora.tool.artifact.write",
  "aivora.tool.browser.navigate",
  "aivora.tool.browser.read-text",
  "aivora.tool.browser.click",
  "aivora.tool.browser.type",
  "aivora.director.delegate",
]

function registryWith(ids: readonly string[] = CAPABILITIES): CapabilityRegistry {
  const registry = createCapabilityRegistry()
  for (const id of ids) {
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
    if (!registered.ok) throw new Error(registered.refusal.message)
  }
  return registry
}

function loadedTeam(): Team {
  const load = loadAgencyTeam({ capabilities: registryWith(), root: ROOT })
  if (!load.ok) throw new Error(load.refusal.message)
  return load.team
}

function deskWith(team: Team = loadedTeam()) {
  const audit = createAuditLog({ now: () => Date.parse("2026-05-01T09:00:00.000Z") })
  return { desk: createDelegationDesk({ team, audit }), audit, team }
}

/** One delegation that satisfies S2 in full; each case overrides one field of it. */
function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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

/** One completion that satisfies S2 in full; each case overrides one field of it. */
function completion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    delegationId: "delegation-writer-1",
    workerId: "aivora.worker.writer",
    outcome: "completed",
    evidence: [
      {
        command: "pnpm vitest run apps/backend/test/copy.test.ts",
        exitCode: 0,
        output: "1 passed — copy/press-release.md written",
      },
    ],
    files: ["copy/press-release.md"],
    risk: [],
    ...overrides,
  }
}

function acceptedDelegation(desk: ReturnType<typeof deskWith>["desk"], overrides = {}) {
  const outcome = desk.delegate(request(overrides))
  if (!outcome.ok) throw new Error(`fixture delegation refused: ${outcome.refusal.message}`)
  return outcome.delegation
}

type DelegationRefusalOutcome = { ok: false; refusal: DelegationRefusal }
type CompletionRefusalOutcome = { ok: false; refusal: CompletionRefusal }

describe("a valid delegation is accepted, bounded and recorded", () => {
  const cases = [
    {
      name: "research",
      delegationId: "delegation-research-1",
      workerId: "aivora.worker.research",
      paths: ["research"],
      skills: ["aivora.skill.market-brief"],
      tools: ["aivora.tool.browser.navigate", "aivora.tool.browser.read-text"],
    },
    {
      name: "writing",
      delegationId: "delegation-writer-1",
      workerId: "aivora.worker.writer",
      paths: ["copy"],
      skills: ["aivora.skill.press-kit"],
      tools: ["aivora.tool.artifact.write"],
    },
    {
      name: "review",
      delegationId: "delegation-review-1",
      workerId: "aivora.worker.reviewer",
      paths: ["reviews"],
      skills: ["aivora.skill.review-checklist"],
      tools: [],
    },
  ] as const

  it.each(cases)("accepts a delegation to the $name worker", (workerCase) => {
    const { desk, audit } = deskWith()

    const outcome = desk.delegate(
      request({
        delegationId: workerCase.delegationId,
        workerId: workerCase.workerId,
        paths: workerCase.paths,
        skills: workerCase.skills,
        tools: workerCase.tools,
      }),
    )

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.delegation.delegationId).toBe(workerCase.delegationId)
    expect(outcome.delegation.workerId).toBe(workerCase.workerId)
    expect(outcome.delegation.directorId).toBe(DIRECTOR_ID)
    expect(outcome.delegation.paths).toEqual(workerCase.paths)
    expect(outcome.delegation.tools).toEqual(workerCase.tools)
    // The harness resolves the roster's pin; the request only named the skill id.
    expect(outcome.delegation.skills.map((skill) => skill.id)).toEqual(workerCase.skills)
    expect(outcome.delegation.skills[0]?.sha256).toBeTruthy()
    expect(outcome.delegation.budget).toEqual({ maxCostUsd: 2.5, maxTokens: 120_000 })
    expect(desk.delegation(workerCase.delegationId)?.state).toBe("accepted")

    const records = audit.records().filter((record) => record.event === "delegation")
    expect(records).toHaveLength(1)
    const [record] = records
    expect(record).toMatchObject({
      delegationId: workerCase.delegationId,
      directorId: DIRECTOR_ID,
      workerId: workerCase.workerId,
      result: "accepted",
    })
  })

  it("records the request's digest and never its arguments", () => {
    const marker = "goal-marker-6c1f9a-do-not-log"
    const { desk, audit } = deskWith()

    desk.delegate(request({ goal: `Write the spring campaign brief ${marker}` }))

    const [record] = audit.records().filter((entry) => entry.event === "delegation")
    expect(record).toBeDefined()
    expect(JSON.stringify(record)).not.toContain(marker)
    const digest = (record as unknown as { requestDigest: string }).requestDigest
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it("lists the delegations it accepted, in acceptance order", () => {
    const { desk } = deskWith()

    acceptedDelegation(desk, { delegationId: "delegation-writer-1" })
    acceptedDelegation(desk, { delegationId: "delegation-writer-2" })

    expect(desk.delegations().map((entry) => entry.delegation.delegationId)).toEqual([
      "delegation-writer-1",
      "delegation-writer-2",
    ])
  })
})

interface DelegationRefusalCase {
  readonly name: string
  readonly request: unknown
  readonly code: DelegationRefusal["code"]
  readonly field: string
}

/** S2's seven invalid-delegation cases, (a) to (g), each with the field it names. */
const delegationRefusals: readonly DelegationRefusalCase[] = [
  {
    // (a) unknown worker id
    name: "an unknown worker id",
    request: request({ workerId: "aivora.worker.strategist" }),
    code: "unknown_worker",
    field: "workerId",
  },
  {
    // (b) a requested path outside that worker's scope
    name: "a path outside the worker's scope",
    request: request({ paths: ["copy", "reviews"] }),
    code: "path_outside_scope",
    field: "paths.1",
  },
  {
    name: "a path that climbs out of the workspace root",
    request: request({ paths: ["../secrets"] }),
    code: "path_outside_scope",
    field: "paths.0",
  },
  {
    // (c) a skill not in its skills
    name: "a skill the worker may not load",
    request: request({ skills: ["aivora.skill.market-brief"] }),
    code: "skill_not_granted",
    field: "skills.0",
  },
  {
    // (d) a tool not in its tools
    name: "a tool the worker may not call",
    request: request({ tools: ["aivora.tool.browser.navigate"] }),
    code: "tool_not_granted",
    field: "tools.0",
  },
  {
    // (e) a delegation addressed to the director itself
    name: "a delegation addressed to the director itself",
    request: request({ workerId: DIRECTOR_ID }),
    code: "self_delegation",
    field: "workerId",
  },
  {
    // (f) no acceptance criteria
    name: "a delegation without acceptance criteria",
    request: request({ acceptance: undefined }),
    code: "missing_acceptance_criteria",
    field: "acceptance",
  },
  {
    name: "acceptance criteria without a command",
    request: request({ acceptance: { command: "", expectedObservation: "it exists" } }),
    code: "missing_acceptance_criteria",
    field: "acceptance.command",
  },
  {
    name: "acceptance criteria without an expected observation",
    request: request({ acceptance: { command: "pnpm test", expectedObservation: "" } }),
    code: "missing_acceptance_criteria",
    field: "acceptance.expectedObservation",
  },
  {
    // (g) no declared per-session cost and token budget
    name: "a delegation without a budget",
    request: request({ budget: undefined }),
    code: "missing_budget",
    field: "budget",
  },
  {
    name: "a budget without a token ceiling",
    request: request({ budget: { maxCostUsd: 1 } }),
    code: "missing_budget",
    field: "budget.maxTokens",
  },
  {
    name: "a request that is not a delegation at all",
    request: "delegate please",
    code: "invalid_delegation",
    field: "request",
  },
  {
    name: "a delegation without an id",
    request: request({ delegationId: "" }),
    code: "invalid_delegation",
    field: "delegationId",
  },
]

describe("each invalid delegation is refused, named and recorded, and starts nothing", () => {
  it.each(delegationRefusals)("$name", ({ request: input, code, field }) => {
    const { desk, audit } = deskWith()

    const outcome = desk.delegate(input) as DelegationRefusalOutcome

    expect(outcome.ok).toBe(false)
    expect(outcome.refusal.code).toBe(code)
    expect(outcome.refusal.field).toBe(field)
    expect(outcome.refusal.message).toContain(field)
    // Nothing started, so nothing can be completed later.
    expect(desk.delegations()).toEqual([])
    expect(desk.delegation("delegation-writer-1")).toBeUndefined()

    // S4 g: a refused delegation is an audit record with its reason.
    const [record] = audit.records().filter((entry) => entry.event === "delegation")
    expect(record).toMatchObject({ result: "refused", reason: code })
  })

  it("refuses an unknown worker before it reads anything else about it", () => {
    const { desk } = deskWith()

    const outcome = desk.delegate(
      request({ workerId: "aivora.worker.strategist", paths: ["../secrets"] }),
    ) as DelegationRefusalOutcome

    expect(outcome.refusal.code).toBe("unknown_worker")
  })
})

describe("a completion is accepted only when its four fields hold up", () => {
  it("accepts a completion, records it, and marks the delegation completed", () => {
    const { desk, audit } = deskWith()
    acceptedDelegation(desk)

    const outcome = desk.complete(completion())

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.completion.outcome).toBe("completed")
    expect(outcome.completion.files).toEqual(["copy/press-release.md"])
    expect(desk.delegation("delegation-writer-1")?.state).toBe("completed")

    const [record] = audit.records().filter((entry) => entry.event === "completion")
    expect(record).toMatchObject({
      delegationId: "delegation-writer-1",
      workerId: "aivora.worker.writer",
      outcome: "completed",
      result: "accepted",
    })
    expect((record as unknown as { reportDigest: string }).reportDigest).toMatch(/^[0-9a-f]{64}$/)
  })

  it("accepts a partial report as a completion, but never treats the delegation as done", () => {
    const { desk } = deskWith()
    acceptedDelegation(desk)

    const outcome = desk.complete(
      completion({
        outcome: "blocked",
        evidence: [{ command: "pnpm test", exitCode: 1, output: "3 failing" }],
        files: [],
        risk: ["The client has not sent the approved claims list"],
      }),
    )

    expect(outcome.ok).toBe(true)
    expect(desk.delegation("delegation-writer-1")?.state).toBe("failed")
    expect(desk.delegation("delegation-writer-1")?.reason).toBe("blocked")
  })

  it("records the report's digest and never its prose", () => {
    const marker = "evidence-marker-91ba-do-not-log"
    const { desk, audit } = deskWith()
    acceptedDelegation(desk)

    desk.complete(
      completion({
        evidence: [{ command: "pnpm test", exitCode: 0, output: `all green ${marker}` }],
      }),
    )

    const [record] = audit.records().filter((entry) => entry.event === "completion")
    expect(JSON.stringify(record)).not.toContain(marker)
  })
})

interface CompletionRefusalCase {
  readonly name: string
  readonly report: Record<string, unknown>
  readonly code: CompletionRefusal["code"]
  readonly field: string
}

const completionRefusals: readonly CompletionRefusalCase[] = [
  {
    name: "a completion without evidence",
    report: completion({ evidence: [] }),
    code: "missing_evidence",
    field: "evidence",
  },
  {
    name: "a completion without an evidence field at all",
    report: completion({ evidence: undefined }),
    code: "missing_evidence",
    field: "evidence",
  },
  {
    name: "a completion naming a file outside its delegation's scope",
    report: completion({ files: ["copy/press-release.md", "research/brief.md"] }),
    code: "file_outside_scope",
    field: "files.1",
  },
  {
    name: "a completion naming a file that climbs out of the root",
    report: completion({ files: ["../secrets.env"] }),
    code: "file_outside_scope",
    field: "files.0",
  },
  {
    name: "a completed claim with a non-zero exit code behind it",
    report: completion({
      evidence: [{ command: "pnpm test", exitCode: 1, output: "1 failing" }],
    }),
    code: "failed_evidence",
    field: "evidence.0.exitCode",
  },
  {
    name: "a completed claim contradicted by its own risk line",
    report: completion({ risk: ["Blocked: legal has not approved the claims"] }),
    code: "risk_contradicts_outcome",
    field: "risk.0",
  },
  {
    name: "a report from a different worker",
    report: completion({ workerId: "aivora.worker.research" }),
    code: "worker_mismatch",
    field: "workerId",
  },
  {
    name: "a report whose evidence entry is not S2's shape",
    report: completion({ evidence: [{ command: "pnpm test", exitCode: "0", output: "ok" }] }),
    code: "invalid_report",
    field: "evidence.0.exitCode",
  },
]

describe("each invalid completion is refused and the delegation is recorded failed", () => {
  it.each(completionRefusals)("$name", ({ report, code, field }) => {
    const { desk, audit } = deskWith()
    acceptedDelegation(desk)

    const outcome = desk.complete(report) as CompletionRefusalOutcome

    expect(outcome.ok).toBe(false)
    expect(outcome.refusal.code).toBe(code)
    expect(outcome.refusal.field).toBe(field)
    expect(outcome.refusal.message).toContain(field)

    // S2: the harness records the delegation as failed, with the reason.
    const record = desk.delegation("delegation-writer-1")
    expect(record?.state).toBe("failed")
    expect(record?.reason).toBe(code)

    const [logged] = audit.records().filter((entry) => entry.event === "completion")
    expect(logged).toMatchObject({ result: "refused", reason: code })
  })

  it("leaves the accepted delegation alone when the report names another one", () => {
    const { desk, audit } = deskWith()
    acceptedDelegation(desk)

    const outcome = desk.complete(
      completion({ delegationId: "delegation-never-accepted" }),
    ) as CompletionRefusalOutcome

    expect(outcome.refusal.code).toBe("unknown_delegation")
    expect(desk.delegation("delegation-writer-1")?.state).toBe("accepted")
    const [logged] = audit.records().filter((entry) => entry.event === "completion")
    expect(logged).toMatchObject({ result: "refused", reason: "unknown_delegation" })
  })

  it("refuses a report that is not an object, and cannot mark a delegation it cannot name", () => {
    const { desk, audit } = deskWith()
    acceptedDelegation(desk)

    const outcome = desk.complete("done!") as CompletionRefusalOutcome

    expect(outcome.refusal.code).toBe("invalid_report")
    expect(outcome.refusal.field).toBe("report")
    expect(desk.delegation("delegation-writer-1")?.state).toBe("accepted")
    const [logged] = audit.records().filter((entry) => entry.event === "completion")
    expect(logged).toMatchObject({ result: "refused", reason: "invalid_report" })
  })
})

describe("the director's own grant cannot reach a worker's tools", () => {
  it("refuses a worker tool call with the contract's 403 and records the denial", async () => {
    const team = loadedTeam()
    const grant = directorGrant(team, registryWith())
    expect(grant.ok).toBe(true)
    if (!grant.ok) return
    const audit = createAuditLog({ now: () => Date.parse("2026-05-01T09:00:00.000Z") })
    const dispatch = vi.fn(() => "written")

    const outcome = await runToolCall({
      audit,
      grant: grant.grant,
      call: { tool: "aivora.tool.artifact.write", arguments: { path: "copy/press-release.md" } },
      dispatch,
    })

    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.refusal.status).toBe(403)
    expect(outcome.refusal.body).toEqual({
      error: {
        code: "permission_denied",
        tool: "aivora.tool.artifact.write",
        missing: "tools",
      },
    })
    // Zero work happened, and the denial is in the log.
    expect(dispatch).not.toHaveBeenCalled()
    const [record] = audit.records().filter((entry) => entry.event === "tool.call")
    expect(record).toMatchObject({
      tool: "aivora.tool.artifact.write",
      result: "denied",
      reason: "tools",
    })
  })

  it("permits the one tool it does hold, and no other", async () => {
    const team = loadedTeam()
    const grant = directorGrant(team, registryWith())
    if (!grant.ok) throw new Error(grant.refusal.message)
    const audit = createAuditLog()

    const delegated = await runToolCall({
      audit,
      grant: grant.grant,
      call: { tool: "aivora.director.delegate", arguments: { workerId: "aivora.worker.writer" } },
      dispatch: () => "accepted",
    })

    expect(delegated).toMatchObject({ ok: true, result: "accepted" })
  })
})
