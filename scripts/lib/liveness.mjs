import { execFile } from "node:child_process"
import { promisify } from "node:util"

/**
 * Portability-correct process liveness for the acceptance harness.
 *
 * This is the harness's copy of the rule the backend tests already follow
 * (`apps/backend/test/lib/liveness.ts`), kept in plain ESM because `scripts/` has no
 * TypeScript build of its own. Both copies must stay identical in semantics: when one
 * changes, the other changes with it, so `pnpm check` and `pnpm check:acceptance` cannot
 * disagree about whether a process is dead.
 *
 * `kill(pid, 0)` answers "is there an entry for this pid", not "does it still run": a
 * zombie satisfies it on every platform (the entry survives until the parent reaps it),
 * and it throws `EPERM` for a live process owned by another user, which is not "gone"
 * either. `/proc` zombie inspection is the other trap: it only exists on Linux.
 *
 * The run state is what the harness cares about, so ask `ps` instead, except on Windows, which
 * has no zombies: `stat=` is the same
 * keyword on Linux and macOS, and a process counts as gone only when it has no entry left
 * or when its entry is a zombie — it runs no code and holds no socket either way.
 */

const run = promisify(execFile)

function windowsRunState(pid) {
  try {
    process.kill(pid, 0)
    return "running"
  } catch (error) {
    if (error?.code === "ESRCH") return "gone"
    if (error?.code === "EPERM") return "running"
    throw error
  }
}

/**
 * @param {number} pid
 * @returns {Promise<"running" | "zombie" | "gone">}
 */
export async function processRunState(pid) {
  if (process.platform === "win32") return windowsRunState(pid)
  let stdout
  try {
    const result = await run("ps", ["-o", "stat=", "-p", String(pid)])
    stdout = result.stdout
  } catch (error) {
    // `ps` exits non-zero when no process matched; any other failure is a real error.
    if (typeof error?.code === "number") return "gone"
    throw error
  }
  const state = stdout.trim()
  if (state.length === 0) return "gone"
  if (state.startsWith("Z") || state.startsWith("X")) return "zombie"
  return "running"
}

/**
 * True only when the process no longer runs any code and holds no socket.
 *
 * @param {number} pid
 * @returns {Promise<boolean>}
 */
export async function isProcessGone(pid) {
  return (await processRunState(pid)) !== "running"
}

/**
 * Polls the run state until it matches `expected` or the timeout expires.
 *
 * @param {number} pid
 * @param {"running" | "zombie" | "gone"} expected
 * @param {number} timeoutMs
 * @returns {Promise<"running" | "zombie" | "gone">}
 */
export async function waitForRunState(pid, expected, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let observed = await processRunState(pid)
  while (Date.now() < deadline && observed !== expected) {
    await sleep(50)
    observed = await processRunState(pid)
  }
  return observed
}

/**
 * @param {number} pid
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
export async function waitUntilGone(pid, timeoutMs) {
  return (await waitForRunState(pid, "gone", timeoutMs)) === "gone"
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
