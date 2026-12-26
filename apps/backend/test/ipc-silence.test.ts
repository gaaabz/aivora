import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { canConnect, sleep } from "./lib/liveness.ts"

/**
 * A silent but open channel is a live main, not a dead one.
 *
 * The backend is spawned the way main does it — behind a fork IPC channel — and that
 * channel stays open while nothing is sent over it. That is exactly what a main thread
 * blocked in a synchronous dialog or a long synchronous task looks like: the process is
 * alive and owns the session, it just is not writing anything for a while.
 *
 * Main's death over that same channel is already covered by the `disconnect` event: the OS
 * closes the pipe when main dies, and a dead parent cannot keep the channel open. So the
 * only thing a silent channel can mean is a live main, and the backend must keep serving
 * for as long as that silence lasts — through the real process boundary, not through any
 * internal deadline.
 *
 * One `{ type: "heartbeat" }` message is sent first, because a liveness deadline armed by a
 * beat is what this property has to rule out: the backend used to end itself about four
 * seconds after that single message.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const READY_LINE = /aivora-backend: listening on 127\.0\.0\.1:(\d+)/

const POLL_INTERVAL_MS = 500
/** Longer than any liveness deadline the backend ever had, on purpose. */
const SILENCE_WINDOW_MS = 6_000
const EXIT_TIMEOUT_MS = 5_000

const children: ChildProcess[] = []

const backendEnv = {
  AIVORA_BACKEND_TOKEN: "ipc-silence-test-token-9b41e2c8",
  AIVORA_ALLOWED_ORIGINS: '["http://127.0.0.1:5173"]',
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

type ExitObservation =
  | { readonly kind: "exit"; readonly code: number | null }
  | { readonly kind: "timeout" }

interface RunningBackend {
  readonly child: ChildProcess
  readonly port: number
  readonly stderr: () => string
}

/** Spawns the real backend behind a fork IPC channel and waits for its listening line. */
async function startBackend(): Promise<RunningBackend> {
  const child = spawn(process.execPath, [BACKEND_ENTRY], {
    env: { ...process.env, ...backendEnv },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  })
  children.push(child)

  let stdout = ""
  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk
  })
  let stderr = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk
  })

  const deadline = Date.now() + 15_000
  let port: number | undefined
  while (Date.now() < deadline && port === undefined) {
    const match = READY_LINE.exec(stdout)
    if (match !== null) port = Number(match[1])
    else await sleep(20)
  }
  if (port === undefined) throw new Error(`never saw the listening line: ${stdout}${stderr}`)

  return { child, port, stderr: () => stderr }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<ExitObservation> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ kind: "timeout" })
    }, timeoutMs)
    child.once("exit", (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ kind: "exit", code })
    })
  })
}

describe("backend on a silent IPC channel", () => {
  it("keeps serving after one beat stops, then follows main when the channel closes", async () => {
    const backend = await startBackend()

    // Exactly one beat, then nothing: a main whose event loop is blocked after having
    // sent its last message before the block.
    backend.child.send({ type: "heartbeat" })

    const silentUntil = Date.now() + SILENCE_WINDOW_MS
    while (Date.now() < silentUntil) {
      expect(
        backend.child.exitCode,
        `the backend ended a live main's session while the channel was merely silent; stderr: ${backend.stderr()}`,
      ).toBeNull()
      expect(await canConnect(backend.port)).toBe(true)
      expect(backend.stderr()).not.toContain("heartbeat-lost")
      await sleep(POLL_INTERVAL_MS)
    }

    // A silent channel is not a dead parent. The net that does the real work still ends
    // the backend: closing the channel is what main's death looks like from here.
    const exited = waitForExit(backend.child, EXIT_TIMEOUT_MS)
    backend.child.disconnect()

    expect(await exited).toEqual({ kind: "exit", code: 0 })
    expect(backend.stderr()).toContain("aivora-backend: shutting down (ipc-disconnect)")
    expect(await canConnect(backend.port)).toBe(false)
  })
})
