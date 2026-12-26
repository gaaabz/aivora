import { type ChildProcess, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { isProcessGone, processRunState, waitForRunState } from "./lib/liveness.ts"

/**
 * The parent-death tests are only as good as their "is the process gone" decision, so
 * that decision is exercised here against real processes in the three states that matter:
 * running, a zombie (which satisfies `kill(pid, 0)` on every platform) and gone.
 */

const ZOMBIE_FIXTURE = fileURLToPath(new URL("./fixtures/zombie-parent.mjs", import.meta.url))

const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

function readFirstJsonLine(
  child: ChildProcess,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let buffer = ""
    let timer: ReturnType<typeof setTimeout>
    const settle = (action: () => void): void => {
      clearTimeout(timer)
      child.stdout?.removeAllListeners("data")
      action()
    }
    timer = setTimeout(
      () => settle(() => reject(new Error(`no output line: ${buffer}`))),
      timeoutMs,
    )
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk
      const index = buffer.indexOf("\n")
      if (index === -1) return
      const line = buffer.slice(0, index)
      settle(() => resolve(JSON.parse(line) as Record<string, unknown>))
    })
  })
}

describe("process liveness probe", () => {
  it("reports a running process as alive, including one this user may not signal", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    })
    children.push(child)
    const pid = child.pid
    if (pid === undefined) throw new Error("child had no pid")

    expect(await processRunState(pid)).toBe("running")
    expect(await isProcessGone(pid)).toBe(false)

    // pid 1 belongs to another user on a normal host: `kill(1, 0)` throws EPERM there,
    // which says "not allowed", never "gone". The process is alive either way.
    const foreignPid = process.platform === "win32" ? 4 : 1
    expect(await processRunState(foreignPid)).toBe("running")
    expect(await isProcessGone(foreignPid)).toBe(false)
  })

  it.skipIf(process.platform === "win32")(
    "reports a zombie as gone without relying on one platform's process table (Windows has no zombies)",
    async () => {
      const parent = spawn(process.execPath, [ZOMBIE_FIXTURE], {
        stdio: ["ignore", "pipe", "ignore"],
      })
      children.push(parent)

      const line = await readFirstJsonLine(parent)
      const zombiePid = Number(line.childPid)
      expect(Number.isInteger(zombiePid)).toBe(true)

      // The fixture stops itself, so the dead child is never reaped: a real zombie.
      expect(await waitForRunState(zombiePid, "zombie", 15_000)).toBe("zombie")
      expect(await isProcessGone(zombiePid)).toBe(true)

      // It is a zombie, not a reaped pid: only a stopped parent can be why.
      expect(await processRunState(parent.pid ?? -1)).toBe("running")
    },
  )
})
