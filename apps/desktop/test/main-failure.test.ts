import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { routeMainFailure, startBackend } from "../src/backend.ts"

/**
 * A failure after the backend is live (for example a window that throws) must go through
 * the graceful quit path, which stops the child. `app.exit(1)` skips `before-quit` and
 * would leave the backend to the IPC channel closing, so the routing lives in a helper
 * this test can drive without launching Electron.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../../backend/src/index.ts", import.meta.url))
const origins = ["http://127.0.0.1:5173"]

async function isAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntilGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await isAlive(pid))) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !(await isAlive(pid))
}

describe("failure while a backend is live", () => {
  it("stops the backend child before quitting and never hard-exits", async () => {
    const handle = await startBackend({
      entry: BACKEND_ENTRY,
      token: "main-failure-token-3a8f",
      allowedOrigins: origins,
      startupTimeoutMs: 15_000,
    })

    const events: string[] = []
    routeMainFailure({
      stopBackend: () => {
        events.push("stop")
        handle.stop()
      },
      gracefulQuit: () => {
        events.push("quit")
      },
      hardExit: (code) => {
        events.push(`exit:${String(code)}`)
      },
    })

    expect(events).toEqual(["stop", "quit"])
    expect(await waitUntilGone(handle.pid, 5_000)).toBe(true)
  })

  it("hard-exits when nothing is running", () => {
    const events: string[] = []
    routeMainFailure({
      gracefulQuit: () => {
        events.push("quit")
      },
      hardExit: (code) => {
        events.push(`exit:${String(code)}`)
      },
    })

    expect(events).toEqual(["exit:1"])
  })
})
