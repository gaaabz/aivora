import { mkdtemp, readFile } from "node:fs/promises"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runAgencyAcceptance } from "./agency-acceptance.mjs"
import { waitUntilGone } from "./lib/liveness.mjs"
import { startDevStack } from "./lib/stack.mjs"

/**
 * `pnpm check:acceptance` — real evidence for the S7 criteria, never part of `pnpm check`.
 *
 * It spawns the real dev stack (Vite + bundled Electron main/preload + forked backend),
 * waits for the window to finish loading, reads the report Electron main wrote from inside
 * the app, prints every observation, then kills the Electron main pid with SIGKILL and
 * proves the backend died and its port refuses connections.
 *
 * The bearer never reaches this script: it stays in main's memory, and the requests the
 * report describes were issued over real TCP by main and by the renderer.
 *
 * The renderer's own drawing is not asserted here: the window is observed through its security
 * surface, its authenticated fetch and a screenshot.
 */

const REPORT_TIMEOUT_MS = 180_000
const DEATH_TIMEOUT_MS = 5_000
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const failures = []

function log(line) {
  process.stdout.write(`[aivora-acceptance] ${line}\n`)
}

function check(condition, criterion, observed) {
  if (condition) {
    log(`PASS  ${criterion}\n      observed: ${observed}`)
    return
  }
  log(`FAIL  ${criterion}\n      observed: ${observed}`)
  failures.push(criterion)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForReport(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      return await readFile(path, "utf8")
    } catch (error) {
      if (error.code !== "ENOENT") throw error
    }
    await sleep(100)
  }
  return undefined
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port })
    socket.setTimeout(2_000)
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("timeout", () => {
      socket.destroy()
      resolve(false)
    })
    socket.once("error", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

const artifacts = await mkdtemp(join(tmpdir(), "aivora-acceptance-"))
const reportPath = join(artifacts, "report.json")
const screenshotPath = join(artifacts, "window.png")

log(`artifacts: ${artifacts}`)

let stack
try {
  stack = await startDevStack({
    log,
    env: {
      AIVORA_HARNESS_OUT: reportPath,
      AIVORA_SHOT_PATH: screenshotPath,
      // Pinned, not inherited: this lane's criteria are the window with **no** session, so a launch
      // must never pick an agent up from the person's shell. `undefined` is an env entry Node omits,
      // so the backend sees no command at all.
      AIVORA_AGENT_COMMAND: undefined,
    },
  })
  log("no-session lane: AIVORA_AGENT_COMMAND is cleared, so no session runs")
  log(`electron main pid: ${String(stack.mainPid)}`)

  const raw = await waitForReport(reportPath, REPORT_TIMEOUT_MS)
  if (raw === undefined) {
    check(false, "the in-app probe produced a report", `no report at ${reportPath}`)
    throw new Error("no acceptance report")
  }

  const report = JSON.parse(raw)
  log(`report:\n${raw.trimEnd()}`)

  if (report.error !== undefined) {
    check(false, "the in-app probe completed", `probe error: ${report.error}`)
  }

  const renderer = report.renderer ?? {}
  check(
    renderer.typeofRequire === "undefined",
    "S7-4 the renderer has no require",
    `typeof require = ${JSON.stringify(renderer.typeofRequire)}`,
  )
  check(
    renderer.typeofProcess === "undefined",
    "S7-4 the renderer has no process",
    `typeof process = ${JSON.stringify(renderer.typeofProcess)}`,
  )
  check(
    String(renderer.requireFs ?? "").startsWith("threw:"),
    "S7-4 require('fs') is unreachable from the renderer",
    `require("fs") = ${JSON.stringify(renderer.requireFs)}`,
  )
  check(
    renderer.typeofWindowAivora === "object",
    "the preload bridge is the only desktop surface",
    `typeof window.aivora = ${JSON.stringify(renderer.typeofWindowAivora)}`,
  )

  const rendererFetch = report.rendererFetch ?? {}
  check(
    rendererFetch.status === 200 && rendererFetch.body === "pong",
    "S7-2 the renderer's authenticated fetch returns pong",
    `browser fetch GET /healthz -> ${JSON.stringify(rendererFetch.status)} ${JSON.stringify(rendererFetch.body)}`,
  )

  const health = report.health ?? {}
  const valid = health.valid?.observed ?? {}
  check(
    valid.status === 200 && valid.body === "pong",
    "S7-2 a fetch with the launch bearer and the allowed Origin returns pong",
    `${health.valid?.description ?? "?"} -> ${JSON.stringify(valid.status)} ${JSON.stringify(valid.body)}`,
  )

  for (const [id, criterion] of [
    ["noBearer", "S7-3 the same fetch without bearer is 401"],
    ["wrongBearer", "S7-3 the same fetch with a wrong bearer is 401"],
    ["missingOrigin", "S7-3 the same fetch without Origin is 401"],
    ["foreignOrigin", "S7-3 the same fetch with a foreign Origin is 401"],
  ]) {
    const entry = health[id] ?? {}
    const observed = entry.observed ?? {}
    check(
      observed.status === 401,
      criterion,
      `${entry.description ?? "?"} -> ${JSON.stringify(observed.status)} ${JSON.stringify(observed.body)}`,
    )
  }

  const shot = report.screenshot
  if (shot === undefined) {
    check(false, "the window was captured", "no screenshot in the report")
    check(
      false,
      "S4 the window screenshot is a non-empty image for the side-by-side comparison",
      "no screenshot in the report",
    )
  } else {
    const png = await readFile(screenshotPath)
    check(
      png.subarray(0, 4).equals(PNG_MAGIC) && png.byteLength > 0,
      "S7-1 the window exists and was captured",
      `${shot.path} (${String(shot.width)}x${String(shot.height)}, ${String(png.byteLength)} bytes, PNG)`,
    )
    check(
      png.byteLength > 0,
      "S4 the window screenshot is a non-empty image for the side-by-side comparison",
      `${shot.path} (${String(shot.width)}x${String(shot.height)}, ${String(png.byteLength)} bytes, PNG)`,
    )
  }

  // (d) main dies, the backend must follow.
  const backendPid = report.backend?.pid
  const backendPort = report.backend?.port
  if (typeof backendPid !== "number" || typeof backendPort !== "number") {
    check(false, "S7-5 the backend pid and port were recorded", JSON.stringify(report.backend))
  } else {
    log(
      `SIGKILL electron main pid ${String(stack.mainPid)}; backend pid ${String(backendPid)} on port ${String(backendPort)}`,
    )
    process.kill(stack.mainPid, "SIGKILL")

    const gone = await waitUntilGone(backendPid, DEATH_TIMEOUT_MS)
    check(
      gone,
      "S7-5 the backend process is gone within 5s of main's death",
      `pid ${String(backendPid)} gone=${String(gone)}`,
    )

    const reachable = await canConnect(backendPort)
    check(
      !reachable,
      "S7-5 the backend port refuses connections after main's death",
      `tcp 127.0.0.1:${String(backendPort)} connected=${String(reachable)}`,
    )
  }
} catch (error) {
  log(`error: ${error instanceof Error ? error.message : String(error)}`)
  failures.push("acceptance harness completed")
} finally {
  await stack?.close().catch(() => {})
}

// S7 of `odd/tasks/agency-director.md` (T14): the director, the team, the skills, the audit, the
// kill switch and the embedded browser, driven against a scripted peer and a real Electron view.
// Its own lanes run after the dev stack is closed, so they start nothing on the renderer's port and
// leave nothing behind.
try {
  await runAgencyAcceptance({ check, log, scratch: join(artifacts, "agency") })
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  log(`agency lane error: ${message}`)
  check(false, "the agency acceptance lane completed", `error: ${message}`)
}

if (failures.length > 0) {
  log(`RESULT: FAIL — ${String(failures.length)} check(s) failed`)
  for (const failure of failures) log(`  - ${failure}`)
  log(`artifacts kept at ${artifacts}`)
  process.exit(1)
}

log("RESULT: PASS — every acceptance check passed")
log(`artifacts kept at ${artifacts}`)
