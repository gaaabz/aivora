import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { canConnect } from "./lib/liveness.ts"

/**
 * R3-shutdowncov-1: the two signals main uses to stop the backend, and the method guard
 * of the only route, were never exercised.
 *
 * The backend runs as its own process and the assertion is what an operator would see:
 * the signal arrives, the process exits cleanly, it says which signal it took, and its
 * loopback port stops accepting connections.
 */

const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const READY_LINE = /aivora-backend: listening on 127\.0\.0\.1:(\d+)/

const children: ChildProcess[] = []

const backendEnv = {
  AIVORA_BACKEND_TOKEN: "shutdown-test-token-3e8f0b41",
  AIVORA_ALLOWED_ORIGINS: '["http://127.0.0.1:5173"]',
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(process.platform === "win32")("backend shutdown (Windows has no signals)", () => {
  it.each([
    { signal: "SIGTERM" as const, reason: "sigterm" },
    { signal: "SIGINT" as const, reason: "sigint" },
  ])("stops cleanly on $signal", async ({ signal, reason }) => {
    const backend = spawn(process.execPath, [BACKEND_ENTRY], {
      env: { ...process.env, ...backendEnv },
      stdio: ["ignore", "pipe", "pipe", "ignore"],
    })
    children.push(backend)

    let stdout = ""
    backend.stdout?.setEncoding("utf8")
    backend.stdout?.on("data", (chunk: string) => {
      stdout += chunk
    })
    let stderr = ""
    backend.stderr?.setEncoding("utf8")
    backend.stderr?.on("data", (chunk: string) => {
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
    expect(await canConnect(port)).toBe(true)

    const exited = new Promise<number | null>((resolve) => {
      backend.once("exit", (code) => resolve(code))
    })

    backend.kill(signal)

    expect(await exited).toBe(0)
    expect(stderr).toContain(`aivora-backend: shutting down (${reason})`)
    expect(await canConnect(port)).toBe(false)
  })
})
