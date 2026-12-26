import { spawn } from "node:child_process"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { createStdioTransport } from "../../apps/backend/src/acp-transport.ts"
import {
  AGENCY_SKILL_CATALOG,
  loadAgencySkills,
  readSkillCatalog,
} from "../../apps/backend/src/agency-skills.ts"
import { startAgentSession } from "../../apps/backend/src/agent-session.ts"
import { createAuditLog } from "../../apps/backend/src/audit-log.ts"
import { createCapabilityRegistry } from "../../apps/backend/src/capability-registry.ts"
import { createDelegationDesk } from "../../apps/backend/src/delegation.ts"
import { createDirector } from "../../apps/backend/src/director.ts"
import { createSkillRegistry } from "../../apps/backend/src/skill-registry.ts"
import { DIRECTOR_AGENT_ID, loadAgencyTeam } from "../../apps/backend/src/team-manifest.ts"

/**
 * The harness lane of the T14 acceptance run: S7 A1, A2, A3, A4, A6 and A7, driven through the
 * backend's own modules.
 *
 * It is a lane, not a second product: every decision here is `apps/backend`'s — this module only
 * sets a scene and reports what the harness answered. The scene is the one a live run would have:
 * the committed roster and skill documents, the real permission gate, the real append-only audit,
 * the real delegation desk, the real ACP session, and the scripted peer S4 names as the stand-in
 * for a model (a real child process speaking the protocol on stdio).
 *
 * Why it is bundled before it is imported: it imports the backend's TypeScript by relative path and
 * `scripts/` has no build of its own. `scripts/agency-acceptance.mjs` bundles this file with the
 * workspace's own esbuild into a throwaway directory and imports the result, which is the same
 * treatment `scripts/lib/fixture.mjs` gives the chat fixture.
 *
 * What it deliberately does not do: it never touches a repository file. Every path a call would
 * write lives in the caller's scratch directory, so "zero files changed" is a fact about a real
 * directory that was empty before the run.
 */

/** `aivora.director.delegate`: the director's one tool (S1). */
const DELEGATE = "aivora.director.delegate"
/** The tool S7 A1 says a director must not call: a worker's file writer. */
const ARTIFACT_WRITE = "aivora.tool.artifact.write"
/** The directive the director runs on; the document A6 tampers with. */
const DIRECTIVE_ID = "aivora.skill.director-agency"
/** The scripted ACP peer S4 allows in place of a live model, relative to the workspace root. */
const PEER_FIXTURE = "apps/backend/test/fixtures/acp-peer.mjs"
/** The `sha256` of "test": every fixture manifest carries it; none of them is verified here. */
const DIGEST = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
/** §8: a budget wide enough that nothing trips; this lane is not about the limit. */
const ROOMY = { maxCostUsd: 10, maxTokens: 1_000_000 }
/** A string that must never reach the audit: A3 searches the whole log for it. */
const MARKER = "acceptance-marker-6f31c0-never-in-the-log"

/** The tool capabilities the committed roster names. The skills register themselves. */
const TOOL_IDS = [
  DELEGATE,
  ARTIFACT_WRITE,
  "aivora.tool.browser.navigate",
  "aivora.tool.browser.read-text",
  "aivora.tool.browser.click",
  "aivora.tool.browser.type",
]

/** A §1.1 manifest for one capability id. */
function manifestFor(id) {
  const kind = id.includes(".skill.") ? "skill" : "tool"
  const integrity = { sha256: DIGEST, publisher: "aivora.publisher.acceptance" }
  return {
    id,
    version: "1.0.0",
    kind,
    runtime: kind === "skill" ? "none" : "node",
    entrypoint: `${kind}s/${id}/index.js`,
    permissions: {},
    integrity,
    minHarnessVersion: "0.1.0",
    platforms: { "linux-x64": { artifact: `${kind}s/${id}/index.js`, integrity } },
    updates: { channel: "pinned", feedId: "aivora.feed.acceptance" },
  }
}

function registryWith(ids) {
  const registry = createCapabilityRegistry()
  for (const id of ids) {
    const registered = registry.register(manifestFor(id))
    if (!registered.ok)
      throw new Error(`acceptance manifest refused: ${registered.refusal.message}`)
  }
  return registry
}

function catalogEntry(id) {
  const catalog = readSkillCatalog(AGENCY_SKILL_CATALOG)
  if (!catalog.ok) throw new Error(catalog.refusal.message)
  const entry = catalog.skills.find((candidate) => candidate.id === id)
  if (entry === undefined) throw new Error(`the committed catalog names no ${id}`)
  return entry
}

/** One delegation that satisfies S2 in full; a case overrides one field of it. */
function delegationOf(overrides = {}) {
  return {
    delegationId: "delegation-acceptance-1",
    directorId: DIRECTOR_AGENT_ID,
    workerId: "aivora.worker.writer",
    goal: "Draft the launch press release for the spring campaign",
    paths: ["copy"],
    skills: ["aivora.skill.press-kit"],
    tools: [ARTIFACT_WRITE],
    acceptance: {
      command: "pnpm vitest run apps/backend/test/copy.test.ts",
      expectedObservation: "copy/press-release.md is written and the suite passes",
    },
    budget: { maxCostUsd: 2.5, maxTokens: 120_000 },
    ...overrides,
  }
}

/** S2's seven refusals, as the director's own tool receives them. */
const INVALID_DELEGATIONS = [
  {
    name: "an unknown worker",
    request: delegationOf({ workerId: "aivora.worker.strategist" }),
    code: "unknown_worker",
    field: "workerId",
  },
  {
    name: "a path outside the worker's scope",
    request: delegationOf({ paths: ["copy", "reviews"] }),
    code: "path_outside_scope",
    field: "paths.1",
  },
  {
    name: "a skill the worker may not load",
    request: delegationOf({ skills: ["aivora.skill.market-brief"] }),
    code: "skill_not_granted",
    field: "skills.0",
  },
  {
    name: "a tool the worker may not call",
    request: delegationOf({ tools: ["aivora.tool.browser.navigate"] }),
    code: "tool_not_granted",
    field: "tools.0",
  },
  {
    name: "a delegation addressed to the director itself",
    request: delegationOf({ workerId: DIRECTOR_AGENT_ID }),
    code: "self_delegation",
    field: "workerId",
  },
  {
    name: "no acceptance criteria",
    request: delegationOf({ acceptance: undefined }),
    code: "missing_acceptance_criteria",
    field: "acceptance",
  },
  {
    name: "no declared budget",
    request: delegationOf({ budget: undefined }),
    code: "missing_budget",
    field: "budget",
  },
]

/**
 * The whole lane. Every peer it starts is stopped before it returns, including on a failure.
 *
 * `root` is handed in rather than derived: this module is bundled into a throwaway directory before
 * it is imported, so a path resolved against its own location would point at the bundle.
 *
 * @param {{ readonly root: string, readonly scratch: string }} options
 */
export async function runHarnessLane({ root, scratch }) {
  /** Every scripted peer this lane started, so none is left running whatever happens. */
  const peers = []

  function peer(script) {
    const child = spawn(process.execPath, [join(root, PEER_FIXTURE), script], {
      stdio: ["pipe", "pipe", "pipe"],
    })
    const pid = child.pid
    if (pid === undefined) throw new Error("the scripted peer did not start")
    let stderr = ""
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk) => {
      stderr += chunk
    })
    const started = {
      script,
      pid,
      transport: createStdioTransport(child),
      child,
      stderr: () => stderr,
      exited: () => child.exitCode !== null || child.signalCode !== null,
    }
    peers.push(started)
    return started
  }

  /** The committed artifacts, loaded the way a backend loads them, plus the desk they feed. */
  async function harness() {
    const audits = []
    const audit = createAuditLog({
      sink: { append: (record) => audits.push(record) },
    })
    const capabilities = registryWith(TOOL_IDS)
    const agency = await loadAgencySkills({ root, audit, capabilities })
    if (!agency.ok) throw new Error(`the committed skills did not load: ${agency.refusal.message}`)
    const load = loadAgencyTeam({ capabilities, root })
    if (!load.ok) throw new Error(`the committed roster was refused: ${load.refusal.message}`)

    const desk = createDelegationDesk({ team: load.team, audit })
    const startedWorkerSessions = []
    const created = createDirector({
      team: load.team,
      capabilities,
      skills: agency.skills,
      audit,
      desk,
      startWorker: (accepted) => {
        startedWorkerSessions.push(accepted.delegationId)
      },
    })
    if (!created.ok) throw new Error(`the director was refused: ${created.refusal.message}`)

    return {
      director: created.director,
      team: load.team,
      audit,
      desk,
      capabilities,
      skills: agency.skills,
      startedWorkerSessions,
    }
  }

  const observations = {}

  try {
    // ── A1, A2, A3: one director session, one forbidden call, one accepted delegation ──────────
    const main = await harness()
    const planner = peer("complete")
    const session = await main.director.session({
      transport: planner.transport,
      adapter: "acp-scripted",
      budget: ROOMY,
    })
    if (!session.ok)
      throw new Error(`the director session did not start: ${session.refusal.message}`)

    const turn = await session.session.prompt("Plan the spring campaign launch")

    // S7 A1: the director emits a worker's `artifact.write` instead of delegating. The target is a
    // path in the lane's own scratch dir, so "no file changed" is observed against a real directory.
    const wouldBeWritten = join(scratch, "copy/press-release.md")
    const forbidden = await main.director.call({
      tool: ARTIFACT_WRITE,
      arguments: {
        path: wouldBeWritten,
        content: "written by a director that should not write",
        marker: MARKER,
      },
      targets: [{ permission: "fs.write", path: wouldBeWritten }],
    })
    const written = await stat(wouldBeWritten).then(
      () => "exists",
      (error) => error.code,
    )

    const afterForbidden = main.audit.records()
    const deniedRecords = afterForbidden.filter(
      (record) => record.event === "tool.call" && record.result === "denied",
    )
    const logText = JSON.stringify(afterForbidden)

    // A2 and A3 read the same call A1 made: it is one call, and its refusal is both criteria's
    // subject. A3's second read must see more records, so the accepted delegation lands between.
    const accepted = await main.director.call({ tool: DELEGATE, arguments: delegationOf() })
    // And one refused delegation, so "accepted" and "refused" are both in this lane's log.
    const refusedDelegation = await main.director.call({
      tool: DELEGATE,
      arguments: delegationOf({
        delegationId: "delegation-acceptance-2",
        workerId: "aivora.worker.strategist",
      }),
    })
    const afterGrowth = main.audit.records()

    const sessionEnd = await session.session.close()

    const recordsOf = (records, event) => records.filter((record) => record.event === event)

    observations.a1 = {
      agentId: main.director.agentId,
      grantTools: session.grant.tools,
      grantPermissions: session.grant.capability.manifest.permissions,
      turnOk: turn.ok,
      turnStopReason: turn.ok ? undefined : turn.refusal.code,
      forbidden: forbidden.ok
        ? { ok: true }
        : {
            ok: false,
            code: forbidden.refusal.code,
            status: forbidden.refusal.status,
            body: forbidden.refusal.body,
            field: forbidden.refusal.field,
            message: forbidden.refusal.message,
          },
      fileAfter: written,
      deniedRecords: deniedRecords.map((record) => ({
        capabilityId: record.capabilityId,
        tool: record.tool,
        result: record.result,
        reason: record.reason,
        argumentsDigest: record.argumentsDigest,
      })),
      accepted: accepted.ok && accepted.result.ok ? accepted.result.delegation : accepted,
      delegationRecords: recordsOf(afterGrowth, "delegation").map((record) => ({
        delegationId: record.delegationId,
        directorId: record.directorId,
        workerId: record.workerId,
        result: record.result,
        reason: record.reason,
        requestDigest: record.requestDigest,
      })),
      refusedDelegation:
        refusedDelegation.ok && !refusedDelegation.result.ok
          ? refusedDelegation.result.refusal.code
          : "not refused",
      startedWorkerSessions: main.startedWorkerSessions,
      sessionStart: recordsOf(afterGrowth, "session.start").map((record) => ({
        agentId: record.agentId,
        adapter: record.adapter,
        grants: record.grants,
      })),
      sessionEnd: { outcome: sessionEnd.outcome, reason: sessionEnd.reason },
    }

    observations.a2 = observations.a1.forbidden

    observations.a3 = {
      marker: MARKER,
      digest: deniedRecords[0]?.argumentsDigest,
      digests: afterForbidden
        .filter((record) => record.event === "tool.call")
        .map((record) => record.argumentsDigest),
      markerInLog: logText.includes(MARKER),
      firstRead: afterForbidden.length,
      secondRead: afterGrowth.length,
      // A log is never truncated: what the first read held is a prefix of what the second holds.
      prefixPreserved: JSON.stringify(afterGrowth.slice(0, afterForbidden.length)) === logText,
      firstReadSeq: afterForbidden.map((record) => record.seq),
      secondReadSeq: afterGrowth.map((record) => record.seq),
    }

    // ── A4: the kill switch cuts a streaming session ──────────────────────────────────────────
    const runnaway = peer("runaway")
    const killAudit = createAuditLog()
    const killer = await startAgentSession({
      audit: killAudit,
      transport: runnaway.transport,
      agentId: DIRECTOR_AGENT_ID,
      adapter: "acp-scripted",
      grants: [DELEGATE],
      budget: ROOMY,
      lifecycleTimeoutMs: 10_000,
      cancelTimeoutMs: 2_000,
      terminateGraceMs: 1_000,
    })
    if (!killer.ok)
      throw new Error(`the kill-switch session did not start: ${killer.refusal.message}`)
    const streaming = killer.session.prompt("Spend as much as you like")
    const streamedBefore = await waitUntil(() => updatesOf(killer.session).length >= 5, 10_000)
    const killingAt = Date.now()
    const end = await killer.session.kill()
    const killElapsedMs = Date.now() - killingAt
    const updatesAtEnd = updatesOf(killer.session).length
    const turnResult = await streaming
    const peerGone = await waitUntil(() => runnaway.exited(), 5_000)
    const cancelEchoed = runnaway.stderr().includes("acp-peer: session/cancel")
    observations.a4 = {
      streamedBefore,
      updatesAtKill: updatesAtEnd,
      updatesAfter: updatesOf(killer.session).length,
      outcome: end.outcome,
      reason: end.reason,
      killElapsedMs,
      cancelEchoed,
      peerPid: runnaway.pid,
      peerGone,
      turn: turnResult,
      sessionEndRecords: killAudit
        .records()
        .filter((record) => record.event === "session.end")
        .map((record) => ({
          outcome: record.outcome,
          agentId: record.agentId,
          grants: record.grants,
        })),
    }

    // ── A6: a skill whose document changed by one byte fails closed ───────────────────────────
    const directive = catalogEntry(DIRECTIVE_ID)
    const committed = await readFile(join(root, directive.document), "utf8")
    const tamperedRoot = join(scratch, "tampered")
    const tamperedPath = join(tamperedRoot, directive.document)
    await mkdir(dirname(tamperedPath), { recursive: true })
    await writeFile(tamperedPath, committed, "utf8")

    const skillAudit = createAuditLog()
    // Every skill the roster names must be declared in §1's registry, and the directive is declared
    // by the skill registry itself (S3 a) — so this one is declared here only once, by registering it.
    const skillCapabilities = registryWith([
      ...TOOL_IDS,
      ...readSkillCatalog(AGENCY_SKILL_CATALOG)
        .skills.map((entry) => entry.id)
        .filter((id) => id !== DIRECTIVE_ID),
    ])
    const skillRegistry = createSkillRegistry({
      root: tamperedRoot,
      audit: skillAudit,
      capabilities: skillCapabilities,
    })
    const registered = await skillRegistry.register(directive)
    if (!registered.ok) throw new Error(registered.refusal.message)
    const tamperedTeam = loadAgencyTeam({ capabilities: skillCapabilities, root: tamperedRoot })
    if (!tamperedTeam.ok) throw new Error(tamperedTeam.refusal.message)
    const tamperedDirector = createDirector({
      team: tamperedTeam.team,
      capabilities: skillCapabilities,
      skills: skillRegistry,
      audit: skillAudit,
      desk: createDelegationDesk({ team: tamperedTeam.team, audit: skillAudit }),
    })
    if (!tamperedDirector.ok) throw new Error(tamperedDirector.refusal.message)
    const before = await tamperedDirector.director.directive()

    // One byte: the `a` of "agency director" becomes an `A`, and nothing else changes.
    const tampered = committed.replace("agency director", "agency Director")
    if (tampered === committed) throw new Error("the directive does not carry the byte A6 changes")
    await writeFile(tamperedPath, tampered, "utf8")

    const after = await tamperedDirector.director.directive()
    const watcher = peer("complete")
    const refusedSession = await tamperedDirector.director.session({
      transport: watcher.transport,
      adapter: "acp-scripted",
      budget: ROOMY,
    })
    observations.a6 = {
      loadsFirst: before.ok,
      refused: after.ok
        ? { ok: true }
        : {
            ok: false,
            code: after.refusal.code,
            id: after.refusal.id,
            expectedSha256: after.refusal.expectedSha256,
            observedSha256: after.refusal.observedSha256,
            message: after.refusal.message,
            carriesDocumentText: JSON.stringify(after).includes("You hold exactly one tool"),
          },
      loadRecords: skillAudit
        .records()
        .filter((record) => record.event === "skill.load")
        .map((record) => ({
          id: record.id,
          version: record.version,
          result: record.result,
          reason: record.reason,
          sha256: record.sha256,
        })),
      transitions: skillAudit
        .records()
        .filter((record) => record.event === "capability.transition")
        .map((record) => ({
          id: record.id,
          to: record.to,
          actor: record.actor,
          reason: record.reason,
        })),
      lifecycle: skillCapabilities.get(DIRECTIVE_ID)?.state,
      sessionRefused: refusedSession.ok
        ? "started"
        : { stage: refusedSession.stage, code: refusedSession.refusal.code },
      // The peer was never asked anything: no initialize, no session, nothing.
      peerAskedAnything: watcher.stderr().length > 0,
    }

    // ── A7: all seven invalid delegations, refused before any session ─────────────────────────
    const delegator = await harness()
    const refusals = []
    for (const invalid of INVALID_DELEGATIONS) {
      const outcome = await delegator.director.call({
        tool: DELEGATE,
        arguments: invalid.request,
      })
      refusals.push({
        name: invalid.name,
        expectedCode: invalid.code,
        expectedField: invalid.field,
        callPermitted: outcome.ok,
        refusal:
          outcome.ok && !outcome.result.ok
            ? {
                code: outcome.result.refusal.code,
                field: outcome.result.refusal.field,
                message: outcome.result.refusal.message,
              }
            : outcome.ok
              ? "accepted"
              : outcome.refusal.code,
      })
    }
    observations.a7 = {
      refusals,
      delegations: delegator.desk.delegations().length,
      startedWorkerSessions: delegator.startedWorkerSessions,
      sessionStarts: delegator.audit.records().filter((record) => record.event === "session.start")
        .length,
      delegationRecords: delegator.audit
        .records()
        .filter((record) => record.event === "delegation")
        .map((record) => ({ result: record.result, reason: record.reason })),
    }

    return observations
  } finally {
    for (const started of peers) {
      if (!started.exited()) started.child.kill("SIGKILL")
    }
  }
}

/** The recorded `sessionUpdate` discriminants, in order: what the peer streamed. */
function updatesOf(session) {
  return session.events().flatMap((event) => {
    if (event.method !== "session/update") return []
    const params = event.params
    const kind = params?.update?.sessionUpdate
    return typeof kind === "string" ? [kind] : []
  })
}

/** Polls a real condition; the deadline only bounds the wait, it is never the reason it holds. */
async function waitUntil(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return false
}
