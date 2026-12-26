import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { canConnect, waitUntilGone } from "./lib/liveness.ts"

/**
 * Parent death is a public-interface property of the backend process, so the test
 * spawns the real entry point three ways: behind a stand-in parent it can SIGKILL with no
 * IPC channel (the ppid watchdog on its own), behind a stand-in parent that holds an open
 * and completely silent channel and is then SIGKILLed (the `disconnect` net on its own), and
 * with an IPC channel the test closes itself.
 *
 * "Gone" is decided by `./lib/liveness.ts`, which asks the OS for the run state instead
 * of relying on `kill(pid, 0)` (a zombie satisfies it everywhere) or on `/proc` (Linux
 * only). The released loopback port is asserted too, so a backend that outlived main
 * cannot pass by being a zombie with the server still bound.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const PARENT_FIXTURE = fileURLToPath(new URL("./fixtures/backend-parent.mjs", import.meta.url))
const PARENT_IPC_FIXTURE = fileURLToPath(
  new URL("./fixtures/backend-parent-ipc.mjs", import.meta.url),
)
const READY_LINE = /aivora-backend: listening on 127\.0\.0\.1:(\d+)/

const children: ChildProcess[] = []

const backendEnv = {
  AIVORA_BACKEND_TOKEN: "watchdog-test-token-2f6a8c10",
  AIVORA_ALLOWED_ORIGINS: '["http://127.0.0.1:5173"]',
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

/** Reads a child's stdout until `pattern` shows up; returns the match. */
async function waitForOutput(
  child: ChildProcess,
  pattern: RegExp,
  timeoutMs = 15_000,
): Promise<RegExpExecArray> {
  let buffer = ""
  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk
  })
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const match = pattern.exec(buffer)
    if (match !== null) return match
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`never saw ${String(pattern)}; output was: ${JSON.stringify(buffer)}`)
}

describe("backend parent death", () => {
  it("exits within 5s when its parent is SIGKILLed", async () => {
    const parent = spawn(process.execPath, [PARENT_FIXTURE, BACKEND_ENTRY], {
      env: { ...process.env, ...backendEnv },
      stdio: ["ignore", "pipe", "pipe", "ignore"],
    })
    children.push(parent)

    const handshake = await waitForOutput(parent, /\{"backendPid":(\d+)\}/)
    const backendPid = Number(handshake[1])
    // The watchdog baseline is only meaningful once the backend is actually up.
    const ready = await waitForOutput(parent, READY_LINE)
    const port = Number(ready[1])

    expect(await waitUntilGone(backendPid, 0)).toBe(false)
    expect(await canConnect(port)).toBe(true)

    parent.kill("SIGKILL")

    expect(await waitUntilGone(backendPid, 5_000)).toBe(true)
    expect(await canConnect(port)).toBe(false)
  })

  it("exits when its parent is SIGKILLed while the IPC channel stays open and silent", async () => {
    const parent = spawn(process.execPath, [PARENT_IPC_FIXTURE, BACKEND_ENTRY], {
      env: { ...process.env, ...backendEnv },
      stdio: ["ignore", "pipe", "pipe", "ignore"],
    })
    children.push(parent)

    let stderr = ""
    parent.stderr?.setEncoding("utf8")
    parent.stderr?.on("data", (chunk: string) => {
      stderr += chunk
    })

    const handshake = await waitForOutput(parent, /\{"backendPid":(\d+)\}/)
    const backendPid = Number(handshake[1])
    const ready = await waitForOutput(parent, READY_LINE)
    const port = Number(ready[1])

    expect(await waitUntilGone(backendPid, 0)).toBe(false)
    expect(await canConnect(port)).toBe(true)

    // The channel is open and nothing was ever sent over it, so the backend is not waiting on
    // a message; killing main leaves `disconnect` as the only net that can end it.
    parent.kill("SIGKILL")

    expect(await waitUntilGone(backendPid, 5_000)).toBe(true)
    expect(await canConnect(port)).toBe(false)
    expect(stderr).toContain("aivora-backend: shutting down (ipc-disconnect)")
  })

  it("shuts down gracefully when main's IPC channel closes during boot", async () => {
    const backend = spawn(process.execPath, [BACKEND_ENTRY], {
      env: { ...process.env, ...backendEnv },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })
    children.push(backend)

    let stderr = ""
    backend.stderr?.setEncoding("utf8")
    backend.stderr?.on("data", (chunk: string) => {
      stderr += chunk
    })

    const exited = new Promise<number | null>((resolve) => {
      backend.once("exit", (code) => resolve(code))
    })

    // Main dies inside the boot window: the channel closes before the backend can
    // resolve its awaited server start. Both parent-death nets must already be armed,
    // so this is a graceful shutdown, not an unhandled EPIPE crash nor an orphan.
    backend.disconnect()

    expect(await exited).toBe(0)
    expect(stderr).toContain("aivora-backend: shutting down (ipc-disconnect)")
  })

  it("exits when the IPC channel to main closes, and announced a listening port", async () => {
    const backend = spawn(process.execPath, [BACKEND_ENTRY], {
      env: { ...process.env, ...backendEnv },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })
    children.push(backend)

    const ready = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no ready message over IPC")), 15_000)
      backend.once("message", (message: unknown) => {
        clearTimeout(timer)
        resolve(message as Record<string, unknown>)
      })
      backend.once("exit", (code) => {
        clearTimeout(timer)
        reject(new Error(`backend exited before ready with code ${String(code)}`))
      })
    })

    expect(ready.type).toBe("ready")
    const port = ready.port
    expect(typeof port).toBe("number")
    if (typeof port !== "number") throw new Error("ready message had no port")

    // The announced port is really bound on loopback.
    expect(await canConnect(port)).toBe(true)

    backend.disconnect()

    const pid = backend.pid
    if (pid === undefined) throw new Error("missing backend pid")
    expect(await waitUntilGone(pid, 5_000)).toBe(true)
    expect(await canConnect(port)).toBe(false)
  })
})
