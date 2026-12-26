import { execFile } from "node:child_process"
import { connect } from "node:net"
import { promisify } from "node:util"

/**
 * Portability-correct process liveness for the parent-death evidence.
 *
 * `kill(pid, 0)` answers "is there an entry for this pid", not "does it still run": a
 * zombie satisfies it on every platform (the entry survives until the parent reaps it),
 * and it throws `EPERM` for a live process owned by another user, which is not "gone"
 * either. `/proc` zombie inspection is the other trap: it only exists on Linux.
 *
 * The run state is what these tests care about, so ask `ps` instead, except on Windows, which
 * has no zombies: `stat=` is the same
 * keyword on Linux and macOS, and a process counts as gone only when it has no entry left
 * or when its entry is a zombie — it runs no code and holds no socket either way.
 */

const run = promisify(execFile)

export type ProcessRunState = "running" | "zombie" | "gone"

function windowsRunState(pid: number): ProcessRunState {
  try {
    process.kill(pid, 0)
    return "running"
  } catch (error) {
    const { code } = error as { code?: unknown }
    if (code === "ESRCH") return "gone"
    if (code === "EPERM") return "running"
    throw error
  }
}

export async function processRunState(pid: number): Promise<ProcessRunState> {
  if (process.platform === "win32") return windowsRunState(pid)
  let stdout: string
  try {
    const result = await run("ps", ["-o", "stat=", "-p", String(pid)])
    stdout = result.stdout
  } catch (error) {
    // `ps` exits non-zero when no process matched; any other failure is a real error.
    if (typeof (error as { code?: unknown }).code === "number") return "gone"
    throw error
  }
  const state = stdout.trim()
  if (state.length === 0) return "gone"
  if (state.startsWith("Z") || state.startsWith("X")) return "zombie"
  return "running"
}

/** True only when the process no longer runs any code and holds no socket. */
export async function isProcessGone(pid: number): Promise<boolean> {
  return (await processRunState(pid)) !== "running"
}

export async function waitForRunState(
  pid: number,
  expected: ProcessRunState,
  timeoutMs: number,
): Promise<ProcessRunState> {
  const deadline = Date.now() + timeoutMs
  let observed = await processRunState(pid)
  while (Date.now() < deadline && observed !== expected) {
    await sleep(50)
    observed = await processRunState(pid)
  }
  return observed
}

export async function waitUntilGone(pid: number, timeoutMs: number): Promise<boolean> {
  return (await waitForRunState(pid, "gone", timeoutMs)) === "gone"
}

export function canConnect(port: number): Promise<boolean> {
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

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
