import { type ChildProcess, spawn } from "node:child_process"
import { connect } from "node:net"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

/**
 * R4-005: quitting must not outrun the teardown it scheduled.
 *
 * `stop()` sends SIGTERM and escalates to SIGKILL after a grace period. That escalation
 * used to live on an `unref`'d timer, so a host that quits as soon as `stop()` returns
 * (Electron tears its loop down at quit instead of waiting for child handles) could leave
 * before it ever fired, and a backend that ignores SIGTERM was never killed.
 *
 * The fixture is exactly that host: it supervises a stand-in that ignores SIGTERM, stops
 * it, and reports what it observed. Through the public interface this reads as: when the
 * teardown is finished, the child is really gone and its loopback port is closed.
 */

const STOP_RUNNER = fileURLToPath(new URL("./fixtures/stop-runner.ts", import.meta.url))
const IGNORING_ENTRY = fileURLToPath(new URL("./fixtures/ignores-sigterm.mjs", import.meta.url))
const RUNNER_TIMEOUT_MS = 20_000

const children: ChildProcess[] = []
const supervisedPids: number[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
  for (const pid of supervisedPids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Already gone, which is the expected case.
    }
  }
})

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1")
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

interface RunnerRun {
  readonly exit:
    | { readonly kind: "exit"; readonly code: number | null }
    | { readonly kind: "timeout" }
  readonly lines: Record<string, unknown>[]
  readonly stderr: string
}

function runStopRunner(): Promise<RunnerRun> {
  return new Promise((resolve) => {
    const runner = spawn(process.execPath, [STOP_RUNNER, IGNORING_ENTRY], {
      stdio: ["ignore", "pipe", "pipe", "ignore"],
    })
    children.push(runner)

    let stdout = ""
    runner.stdout?.setEncoding("utf8")
    runner.stdout?.on("data", (chunk: string) => {
      stdout += chunk
    })
    let stderr = ""
    runner.stderr?.setEncoding("utf8")
    runner.stderr?.on("data", (chunk: string) => {
      stderr += chunk
    })

    const settle = (exit: RunnerRun["exit"]): void => {
      const lines: Record<string, unknown>[] = []
      for (const line of stdout.split("\n")) {
        if (line.trim().length === 0) continue
        try {
          lines.push(JSON.parse(line) as Record<string, unknown>)
        } catch {
          // A partial line (a truncated run) is simply not evidence.
        }
      }
      resolve({ exit, lines, stderr })
    }

    const timer = setTimeout(() => settle({ kind: "timeout" }), RUNNER_TIMEOUT_MS)
    runner.once("exit", (code) => {
      clearTimeout(timer)
      settle({ kind: "exit", code })
    })
  })
}

describe("the SIGKILL escalation after SIGTERM", () => {
  it("runs before the quitting host leaves, so an ignoring child ends anyway", async () => {
    const run = await runStopRunner()

    expect(run.exit).toEqual({ kind: "exit", code: 0 })

    const ready = run.lines.find((line) => line.ready === true)
    expect(ready).toBeDefined()
    const port = Number(ready?.port)
    const pid = Number(ready?.pid)
    expect(Number.isInteger(port) && port > 0).toBe(true)
    if (Number.isInteger(pid)) supervisedPids.push(pid)

    const stopped = run.lines.find((line) => line.stopped === true)
    expect(stopped).toBeDefined()
    // Teardown finished only once the SIGKILL escalation had killed the child.
    expect(stopped?.childStillServing).toBe(false)
    expect(Number(stopped?.elapsedMs)).toBeGreaterThanOrEqual(1_000)

    expect(await canConnect(port)).toBe(false)
  })
})
