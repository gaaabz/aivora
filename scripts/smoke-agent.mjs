#!/usr/bin/env node
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { resolveAgentEnv } from "./lib/stack.mjs"

/**
 * `node scripts/smoke-agent.mjs [prompt]` — one real turn through the whole composer path.
 *
 * The suite proves the harness with a scripted peer, and it must stay that way: a test that needed a
 * model, a network and an auth token would be a test nobody could run. This script is the other
 * half, and it is not a test: it is the same launch the window does (`apps/backend/src/index.ts`
 * with the agent the dev stack would resolve), one text over real HTTP on `POST /session/prompt`,
 * every frame the session stream emits, and the turn's own outcome printed as it arrives.
 *
 * It reports rather than asserts a model's prose: what a pass means here is that the prompt went
 * out, the agent's own updates came back on the stream, and the turn ended on its own. If the agent
 * never answers, it says what it saw and exits non-zero within 120s instead of hanging, and the
 * backend's own stderr — including the agent's captured diagnostics on a refused start — is printed
 * rather than swallowed.
 *
 * Nothing is written inside the repository: the backend is spawned with its own fresh temporary
 * directory as the agent's workspace, and that directory is removed when the run ends. The port is
 * the backend's ephemeral one (the OS picks it, and main is told nothing else), so no port this
 * script uses can collide with a running `pnpm dev`.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../apps/backend/src/index.ts", import.meta.url))

/** The one `Origin` this run's launch allows, and the one the requests below carry. */
const ORIGIN = "http://127.0.0.1:5273"

/** The whole run's bound: the deadline ends the wait, never a legitimate turn's own event. */
const BOUND_MS = 120_000

/** How long the agent's first update may take before the run gives up on the backend starting. */
const BOOT_MS = 60_000

/** A grace after the turn's answer, so frames still in flight are printed before the exit. */
const TRAIL_MS = 750

/** What is printed of one frame's data: enough to read the agent's own update, never a log dump. */
const DATA_PREVIEW = 400

const DEFAULT_PROMPT = "In one short sentence, say whether you are a real model."

function say(line) {
  process.stdout.write(`${line}\n`)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One SSE frame, as the route wrote it: its `id`, its `event`, and a readable slice of its data. */
function printFrame(frame) {
  frames += 1
  const fields = new Map()
  for (const line of frame.split("\n")) {
    const colon = line.indexOf(": ")
    if (colon <= 0) continue
    fields.set(line.slice(0, colon), line.slice(colon + 2))
  }
  const data = fields.get("data") ?? ""
  const preview =
    data.length > DATA_PREVIEW
      ? `${data.slice(0, DATA_PREVIEW)}… (+${data.length - DATA_PREVIEW}B)`
      : data
  say(
    `aivora smoke: [sse] id=${fields.get("id") ?? "?"} event=${fields.get("event") ?? "?"} ${preview}`,
  )
}

/** Reads the stream until it is aborted, printing every frame in arrival order. */
async function followStream(body) {
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let index = buffer.indexOf("\n\n")
    while (index !== -1) {
      printFrame(buffer.slice(0, index))
      buffer = buffer.slice(index + 2)
      index = buffer.indexOf("\n\n")
    }
  }
}

let backend
let scratch
let controller
let cleaned = false
/** How many frames the stream delivered: zero of them means the agent said nothing at all. */
let frames = 0

/** Ends the backend (bounded, then SIGKILL) and removes this run's own workspace. */
async function cleanup() {
  if (cleaned) return
  cleaned = true
  controller?.abort()
  if (backend !== undefined && backend.exitCode === null && backend.signalCode === null) {
    const gone = new Promise((resolve) => backend.once("exit", resolve))
    backend.kill("SIGTERM")
    await Promise.race([gone, sleep(5_000)])
    if (backend.exitCode === null && backend.signalCode === null) {
      backend.kill("SIGKILL")
      await Promise.race([gone, sleep(2_000)])
    }
  }
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
}

async function main() {
  const prompt = process.argv[2] ?? DEFAULT_PROMPT
  const token = randomBytes(16).toString("hex")
  const agent = resolveAgentEnv(process.env, { log: say })

  scratch = mkdtempSync(join(tmpdir(), "aivora-smoke-agent-"))
  say(`aivora smoke: the agent's workspace is ${scratch}; starting the backend from it`)

  backend = spawn(process.execPath, [BACKEND_ENTRY], {
    cwd: scratch,
    env: {
      ...process.env,
      ...agent.env,
      AIVORA_BACKEND_TOKEN: token,
      AIVORA_ALLOWED_ORIGINS: JSON.stringify([ORIGIN]),
    },
    stdio: ["ignore", "pipe", "pipe"],
  })

  let out = ""
  backend.stdout?.setEncoding("utf8")
  backend.stdout?.on("data", (chunk) => {
    out += chunk
  })
  backend.stderr?.setEncoding("utf8")
  backend.stderr?.on("data", (chunk) => {
    for (const line of chunk.split("\n"))
      if (line.trim().length > 0) say(`aivora smoke: [backend:err] ${line}`)
  })
  const exited = new Promise((resolve) =>
    backend.once("exit", (code, signal) => resolve({ code, signal })),
  )

  // The backend announces the OS-chosen port on its own stdout; a process that never announces it
  // is a boot refusal, and its stderr is the reason.
  const bootDeadline = Date.now() + BOOT_MS
  let port
  while (port === undefined && Date.now() < bootDeadline) {
    const match = /aivora-backend: listening on 127\.0\.0\.1:(\d+)/.exec(out)
    if (match !== null) port = Number(match[1])
    else if (backend.exitCode !== null) break
    else await sleep(20)
  }
  if (port === undefined) {
    const { code } = await Promise.race([
      exited,
      sleep(1_000).then(() => ({ code: backend.exitCode })),
    ])
    say(
      `aivora smoke: the backend never announced a port (exit=${String(code)}); its stderr is above`,
    )
    return 1
  }

  const base = `http://127.0.0.1:${String(port)}`
  const headers = { authorization: `Bearer ${token}`, origin: ORIGIN }
  say(`aivora smoke: backend listening on ${base}; following GET /session/events first`)

  controller = new AbortController()
  const stream = await fetch(`${base}/session/events`, {
    headers: { ...headers, accept: "text/event-stream" },
    signal: controller.signal,
  })
  say(
    `aivora smoke: GET /session/events ${String(stream.status)} ${stream.headers.get("content-type") ?? ""}`,
  )
  if (stream.status !== 200 || stream.body === null) {
    say(`aivora smoke: the stream is not live, so no turn is observable: ${await stream.text()}`)
    return 1
  }
  const following = followStream(stream.body).catch(() => undefined)
  say(`aivora smoke: POST /session/prompt ${JSON.stringify(prompt)}`)

  const answer = await fetch(`${base}/session/prompt`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ text: prompt }),
  })
  const body = await answer.text()
  say(`aivora smoke: prompt answered ${String(answer.status)} ${body}`)

  // A short trail, so the frames the turn's own answer raced with are still printed.
  await sleep(TRAIL_MS)
  controller.abort()
  await following

  let turn
  try {
    turn = JSON.parse(body)
  } catch {
    turn = undefined
  }
  const completed = answer.status === 200 && turn?.ok === true
  say(
    `aivora smoke: turn ${completed ? "COMPLETED" : "DID NOT COMPLETE"} after ${String(frames)} stream frame(s) — ${
      turn === undefined ? "the answer was not JSON" : JSON.stringify(turn)
    }`,
  )
  if (frames === 0) {
    say("aivora smoke: the agent's updates never reached GET /session/events")
    return 1
  }
  return completed ? 0 : 1
}

const deadline = setTimeout(() => {
  say(`aivora smoke: no turn within ${String(BOUND_MS)}ms; giving up on this agent`)
  void cleanup().finally(() => process.exit(1))
}, BOUND_MS)
deadline.unref()

let code = 1
try {
  code = await main()
} catch (error) {
  say(`aivora smoke: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  clearTimeout(deadline)
  await cleanup()
}
process.exit(code)
