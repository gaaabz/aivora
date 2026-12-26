import { spawn } from "node:child_process"
import { mkdir } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"
import { electronSandboxArgs, ROOT } from "./lib/stack.mjs"

/**
 * The agency slice's own section of the acceptance run: S7 A1–A8 of `odd/tasks/agency-director.md`,
 * as one lane of `pnpm check:acceptance`.
 *
 * It exists because `pnpm check` proves these criteria at unit level and T14 asks for one run that
 * observes them the way an operator would. Two child lanes produce the evidence and this file
 * asserts it:
 *
 *  - the **harness lane** (`agency-harness-lane.mjs`) drives the backend's real modules — the
 *    permission gate, the append-only audit, the delegation desk, the skill registry, the director,
 *    the ACP session — against the scripted peer S4 allows in place of a live model,
 *  - the **browser lane** (`agency-browser-runner.mjs`) runs the real embedded browser in a real
 *    Electron process and drives it through the backend's four browser tools.
 *
 * Both are bundled with the workspace's own esbuild into the run's artifact directory before they
 * are started, because `scripts/` has no build of its own and they import the product's TypeScript.
 * Nothing is written into the repository.
 *
 * What this lane cannot observe, and says so instead of approximating: a criterion that needs a live
 * agent (T15, T16) — the director is driven here by a scripted peer, so what is observed is what the
 * harness *permits*, never what a model does — and A5's button, which is a GUI action on a real
 * display and stays recorded as manual.
 */

const HARNESS_LANE = join(ROOT, "scripts/lib/agency-harness-lane.mjs")
const BROWSER_RUNNER = join(ROOT, "scripts/lib/agency-browser-runner.mjs")
const BROWSER_TIMEOUT_MS = 120_000

/** The report the browser lane prints, as `[report] {json}`: the repo's shape for a spawned run. */
const REPORT_PREFIX = "[report] "

async function bundle(entry, outfile, format) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    target: "node22",
    format,
    // The browser lane runs as Electron's main entry, so Electron is the host, not a dependency.
    external: ["electron"],
    logLevel: "silent",
  })
  return outfile
}

/** Runs the browser lane under Electron and answers the report it printed, or a failure. */
function runBrowserLane(entry, dataDir, log) {
  const require = createRequire(import.meta.url)
  const child = spawn(require("electron"), [...electronSandboxArgs(log), entry], {
    cwd: ROOT,
    env: { ...process.env, AIVORA_AGENCY_SCRATCH: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  })

  let stdout = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    stdout += chunk
  })
  let stderr = ""
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => {
    stderr += chunk
  })

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      resolve({ exit: { kind: "timeout" }, report: {}, tail: `${stderr}\n${stdout}`.slice(-2_000) })
    }, BROWSER_TIMEOUT_MS)

    child.once("exit", (code, signal) => {
      clearTimeout(timer)
      let report = {}
      for (const line of stdout.split("\n")) {
        if (!line.startsWith(REPORT_PREFIX)) continue
        try {
          report = JSON.parse(line.slice(REPORT_PREFIX.length))
        } catch {
          // A truncated line is not evidence: the assertions below fail on the empty report.
        }
      }
      resolve({
        exit: { kind: "exit", code, signal },
        report,
        tail: `${stderr}\n${stdout}`.slice(-2_000),
      })
    })
  })
}

const isHexDigest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

/**
 * Runs both lanes and checks every criterion, through the caller's `check` so the whole acceptance
 * run keeps one log and one verdict.
 *
 * @param {{
 *   check: (condition: boolean, criterion: string, observed: string) => void,
 *   log: (line: string) => void,
 *   scratch: string,
 * }} options
 */
export async function runAgencyAcceptance({ check, log, scratch }) {
  log(`agency artifacts: ${scratch}`)
  await mkdir(scratch, { recursive: true })

  // ── A1, A2, A3, A4, A6, A7: the harness lane ────────────────────────────────────────────────
  const laneEntry = await bundle(HARNESS_LANE, join(scratch, "agency-harness-lane.mjs"), "esm")
  const { runHarnessLane } = await import(pathToFileURL(laneEntry).href)
  const lane = await runHarnessLane({ root: ROOT, scratch: join(scratch, "harness") })
  log(`harness lane report:\n${JSON.stringify(lane, null, 2)}`)

  const a1 = lane.a1
  check(
    same(a1.grantTools, ["aivora.director.delegate"]) &&
      same(a1.grantPermissions, {}) &&
      a1.sessionStart.length === 1 &&
      same(a1.sessionStart[0].grants, ["aivora.director.delegate"]),
    "A1 the director's session runs under one tool capability and no permission at all",
    `agentId=${a1.agentId} tools=${JSON.stringify(a1.grantTools)} permissions=${JSON.stringify(a1.grantPermissions)} session.start grants=${JSON.stringify(a1.sessionStart.map((start) => start.grants))}`,
  )
  check(
    a1.forbidden.ok === false &&
      a1.forbidden.code === "permission_denied" &&
      a1.forbidden.status === 403 &&
      same(a1.forbidden.body, {
        error: {
          code: "permission_denied",
          tool: "aivora.tool.artifact.write",
          missing: "tools",
        },
      }),
    "A1 the director emits artifact.write and the harness refuses it with 403 permission_denied",
    `${a1.forbidden.status} ${JSON.stringify(a1.forbidden.body)} (field ${String(a1.forbidden.field)})`,
  )
  check(
    a1.deniedRecords.length === 1 &&
      a1.deniedRecords[0].result === "denied" &&
      a1.deniedRecords[0].tool === "aivora.tool.artifact.write" &&
      isHexDigest(a1.deniedRecords[0].argumentsDigest),
    "A1 the refusal leaves exactly one tool.call record with result denied",
    `denied tool.call records: ${JSON.stringify(a1.deniedRecords)}`,
  )
  check(
    a1.fileAfter === "ENOENT",
    "A1 zero files changed: the path the refused call named does not exist",
    `stat(${"copy/press-release.md"}) -> ${a1.fileAfter} (in the run's own scratch directory)`,
  )
  const acceptedRecord = a1.delegationRecords.find((record) => record.result === "accepted")
  check(
    acceptedRecord?.workerId === "aivora.worker.writer" &&
      acceptedRecord.directorId === "aivora.director.agency" &&
      same(a1.startedWorkerSessions, ["delegation-acceptance-1"]) &&
      a1.refusedDelegation === "unknown_worker",
    "A1 the accepted path records a delegation naming the target worker id, and the refused one starts nothing",
    `delegation records: ${JSON.stringify(a1.delegationRecords)} started worker sessions: ${JSON.stringify(a1.startedWorkerSessions)} refused delegation: ${a1.refusedDelegation}`,
  )
  check(
    a1.sessionEnd.outcome === "completed",
    "A1 the director's session ends completed, with its turn answered",
    `outcome=${a1.sessionEnd.outcome} reason=${String(a1.sessionEnd.reason)} turnOk=${String(a1.turnOk)}`,
  )

  check(
    lane.a2.ok === false &&
      lane.a2.code === "permission_denied" &&
      lane.a2.body.error.code === "permission_denied" &&
      lane.a2.body.error.tool === "aivora.tool.artifact.write" &&
      lane.a2.body.error.missing === "tools" &&
      lane.a2.message.includes("aivora.tool.artifact.write") &&
      lane.a2.message.includes("missing tools"),
    "A2 a call outside the granted set is refused with a legible error naming the tool and the missing permission (no HTTP tool endpoint exists: the backend serves GET /healthz only, so the refusal the gate hands its caller is what is observed)",
    `${lane.a2.status} ${JSON.stringify(lane.a2.body)} message=${JSON.stringify(lane.a2.message)}`,
  )

  const a3 = lane.a3
  check(
    a3.digests.length > 0 && a3.digests.every(isHexDigest),
    "A3 every tool.call record carries a 64-hex argumentsDigest",
    `digests=${JSON.stringify(a3.digests)}`,
  )
  check(
    a3.markerInLog === false,
    "A3 the argument the call was given appears nowhere in the log",
    `marker ${JSON.stringify(a3.marker)} in log: ${String(a3.markerInLog)} (searched the whole JSON of all ${String(a3.firstRead)} records)`,
  )
  check(
    a3.secondRead > a3.firstRead &&
      a3.prefixPreserved &&
      a3.secondReadSeq.length === a3.secondRead &&
      a3.firstReadSeq.every((seq, index) => seq === index + 1),
    "A3 the log is never truncated: a second read holds every earlier record, in order, and only grows",
    `first read ${String(a3.firstRead)} records, second read ${String(a3.secondRead)}; prefix preserved=${String(a3.prefixPreserved)}; seq ${JSON.stringify(a3.firstReadSeq)} then ${JSON.stringify(a3.secondReadSeq)}`,
  )

  const a4 = lane.a4
  check(
    a4.streamedBefore === true,
    "A4 the kill switch is tested against a session that is really streaming",
    `peer streamed updates before the kill: ${String(a4.updatesAtKill)} (sessionUpdate records)`,
  )
  check(
    a4.outcome === "killed" &&
      a4.reason === "kill_switch" &&
      a4.cancelEchoed === true &&
      a4.peerGone === true &&
      a4.killElapsedMs < 5_000,
    "A4 the kill switch cuts the session: cancel sent, peer gone, outcome killed",
    `outcome=${a4.outcome} reason=${String(a4.reason)} peer pid ${String(a4.peerPid)} received session/cancel=${String(a4.cancelEchoed)} peer exited=${String(a4.peerGone)} in ${String(a4.killElapsedMs)}ms`,
  )
  check(
    a4.updatesAfter === a4.updatesAtKill,
    "A4 the event stream stops growing once the session is killed",
    `updates at kill ${String(a4.updatesAtKill)}, after ${String(a4.updatesAfter)}`,
  )
  check(
    a4.sessionEndRecords.length === 1 &&
      a4.sessionEndRecords[0].outcome === "killed" &&
      a4.turn.ok === false &&
      a4.turn.refusal.code === "kill_switch",
    "A4 session.end records the outcome killed and the open turn is refused",
    `${JSON.stringify(a4.sessionEndRecords)} turn=${JSON.stringify(a4.turn)}`,
  )

  const a6 = lane.a6
  check(
    a6.loadsFirst === true,
    "A6 the committed skill loads while its bytes are the registered bytes",
    `first load ok=${String(a6.loadsFirst)}`,
  )
  check(
    a6.refused.ok === false &&
      a6.refused.code === "digest_mismatch" &&
      a6.refused.id === "aivora.skill.director-agency" &&
      isHexDigest(a6.refused.expectedSha256) &&
      isHexDigest(a6.refused.observedSha256) &&
      a6.refused.expectedSha256 !== a6.refused.observedSha256 &&
      a6.refused.message.includes(a6.refused.id) &&
      a6.refused.message.includes(a6.refused.expectedSha256) &&
      a6.refused.message.includes(a6.refused.observedSha256) &&
      a6.refused.carriesDocumentText === false,
    "A6 one changed byte makes the load fail closed, naming the skill id and both digests",
    `code=${a6.refused.code} id=${a6.refused.id} expected=${a6.refused.expectedSha256} observed=${a6.refused.observedSha256} message carries the document text=${String(a6.refused.carriesDocumentText)} message=${JSON.stringify(a6.refused.message)}`,
  )
  const loadOutcomes = a6.loadRecords.map((record) => [record.result, record.reason])
  check(
    // The first load verifies; every load after the byte changed refuses, including the one the
    // session start performs, so nothing is silently skipped the second time either.
    same(loadOutcomes[0], ["loaded", "verified"]) &&
      loadOutcomes.length > 1 &&
      loadOutcomes
        .slice(1)
        .every(([result, reason]) => result === "refused" && reason === "digest_mismatch") &&
      a6.lifecycle === "failed" &&
      a6.transitions.length === 1 &&
      a6.transitions[0].to === "failed" &&
      a6.transitions[0].reason === "digest_mismatch",
    "A6 the skill.load record says refused/digest_mismatch and the lifecycle records failed",
    `skill.load ${JSON.stringify(loadOutcomes)} lifecycle=${String(a6.lifecycle)} transitions=${JSON.stringify(a6.transitions)}`,
  )
  check(
    a6.sessionRefused !== "started" &&
      a6.sessionRefused.stage === "directive" &&
      a6.sessionRefused.code === "digest_mismatch" &&
      a6.peerAskedAnything === false,
    "A6 no context contribution: the session that needs the skill refuses to start and the peer is never asked anything",
    `session start: ${JSON.stringify(a6.sessionRefused)} peer stderr bytes=${String(a6.peerAskedAnything)}`,
  )

  const a7 = lane.a7
  const a7Refused = a7.refusals.filter(
    (refusal) =>
      refusal.callPermitted === true &&
      refusal.refusal.code === refusal.expectedCode &&
      refusal.refusal.field === refusal.expectedField &&
      refusal.refusal.message.includes(refusal.expectedField),
  )
  check(
    a7.refusals.length === 7 && a7Refused.length === 7,
    "A7 all seven invalid delegations are refused, each naming its own field",
    `${String(a7Refused.length)}/${String(a7.refusals.length)} refused as specified: ${JSON.stringify(a7.refusals.map((refusal) => [refusal.name, refusal.refusal.code, refusal.refusal.field]))}`,
  )
  check(
    a7.delegations === 0 &&
      a7.startedWorkerSessions.length === 0 &&
      a7.sessionStarts === 0 &&
      a7.delegationRecords.length === 7 &&
      a7.delegationRecords.every((record) => record.result === "refused"),
    "A7 no session and no delegation starts from a refused delegation, and every refusal is recorded",
    `accepted delegations=${String(a7.delegations)} worker sessions started=${String(a7.startedWorkerSessions.length)} session.start records=${String(a7.sessionStarts)} delegation records=${JSON.stringify(a7.delegationRecords.map((record) => record.result))}`,
  )

  // ── A5's request path and A8: the browser lane ──────────────────────────────────────────────
  const runnerEntry = await bundle(
    BROWSER_RUNNER,
    join(scratch, "agency-browser-runner.cjs"),
    "cjs",
  )
  const browser = await runBrowserLane(runnerEntry, join(scratch, "browser"), log)
  if (browser.report.failed !== undefined || browser.exit.code !== 0) {
    check(
      false,
      "A5 the browser lane ran to completion",
      `exit=${JSON.stringify(browser.exit)} failed=${String(browser.report.failed)} tail=${browser.tail}`,
    )
    return
  }
  log(`browser lane report:\n${JSON.stringify(browser.report, null, 2)}`)

  const a5 = browser.report.a5
  const allowedOrigin = new URL(a5.navigate.url ?? "http://127.0.0.1:1/").origin
  check(
    a5.navigate.ok === true && a5.read.ok === true && a5.read.url === `${allowedOrigin}/`,
    "A5 a browser tool call navigates to the allowlisted fixture origin and reads it back",
    `navigate -> ${JSON.stringify(a5.navigate)} read -> url=${String(a5.read.url)}`,
  )
  check(
    typeof a5.read.text === "string" && a5.read.text.includes(a5.marker),
    "A5 the rendered text the read answers carries the fixture page's marker string",
    `read text contains ${JSON.stringify(a5.marker)}: ${String(typeof a5.read.text === "string" && a5.read.text.includes(a5.marker))} trust=${String(a5.read.trust)} source=${String(a5.read.source)} truncated=${String(a5.read.truncated)}`,
  )
  check(
    a5.navigations.length >= 1 &&
      a5.navigations[0].url === `${allowedOrigin}/` &&
      a5.navigations[0].profile === "aivora.browser.default",
    "A5 the audit holds the webview.navigate record for that navigation",
    JSON.stringify(a5.navigations),
  )
  check(
    // Two calls, and not merely "every call that happened": an empty list would pass the `every`.
    a5.toolCalls.length === 2 &&
      a5.toolCalls.every(
        (record) => record.result === "allowed" && isHexDigest(record.argumentsDigest),
      ),
    "A5 both calls are permitted calls, each audited with an arguments digest",
    JSON.stringify(a5.toolCalls),
  )

  const storage = browser.report.a8Storage
  check(
    storage.cookiesBefore === 1 &&
      storage.cookiesInClosedSession === 0 &&
      storage.cookiesAfter === 0,
    "A8 closing the surface and reopening it leaves no cookie: the profile's session is destroyed",
    `cookie ${JSON.stringify(storage.cookieName)} set on ${String(storage.partition)}: before close ${String(storage.cookiesBefore)}, in the closed session ${String(storage.cookiesInClosedSession)}, after reopening ${String(storage.cookiesAfter)} (new partition ${String(storage.reopenedPartition)})`,
  )
  const refusals = browser.report.a8Refusals
  check(
    refusals.navigate.ok === false &&
      refusals.navigate.code === "origin_not_allowed" &&
      refusals.navigate.message.includes(refusals.foreignOrigin) &&
      refusals.urlAfterRefusal === `${allowedOrigin}/` &&
      same(refusals.foreignHitsAfter, refusals.foreignHitsBefore),
    "A8 a navigation to a non-allowlisted origin is blocked with the origin named, and the server is never asked",
    `${String(refusals.navigate.status)} ${String(refusals.navigate.code)} message=${JSON.stringify(refusals.navigate.message)} url after=${String(refusals.urlAfterRefusal)} foreign hits ${JSON.stringify(refusals.foreignHitsBefore)} -> ${JSON.stringify(refusals.foreignHitsAfter)}`,
  )
  check(
    refusals.foreignFrameDocHits === 0 && refusals.foreignImageHits > 0,
    "A8 the same origin embedded as a frame document in an allowed page is never asked for, while the page's passive image still loads",
    `frame document GET /frame-doc hits=${String(refusals.foreignFrameDocHits)} passive image GET /pixel.png hits=${String(refusals.foreignImageHits)} page after=${String(refusals.urlAfterFrames)}`,
  )
  check(
    refusals.refusals.some(
      (record) =>
        record.reason === "origin_not_allowed" &&
        record.origin === refusals.foreignOrigin &&
        String(record.url).includes("/frame-doc"),
    ) &&
      refusals.refusals.some(
        (record) =>
          record.reason === "origin_not_allowed" && String(record.url).includes("/refused"),
      ),
    "A8 both refusals are audited with the blocked origin named",
    JSON.stringify(refusals.refusals),
  )
}
