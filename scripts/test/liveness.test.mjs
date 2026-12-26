import { execFile, spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { isProcessGone, processRunState, waitForRunState } from "../lib/liveness.mjs"

/**
 * The acceptance harness proves S7-5 (`el backend muere si muere main`) with this decision,
 * so the decision is exercised here against real processes in the three states that matter:
 * running, a zombie (which satisfies `kill(pid, 0)` on every platform) and gone — plus the
 * two pids an unsound probe gets wrong: one owned by another user, one never created.
 *
 * Nothing here mocks `ps`: a mocked probe would only re-state the implementation.
 */

const ZOMBIE_FIXTURE = fileURLToPath(new URL("./fixtures/zombie-parent.mjs", import.meta.url))

const children = new Set()

afterEach(() => {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    // The zombie fixture stops itself; SIGCONT first so cleanup never leaves it behind.
    if (process.platform !== "win32") child.kill("SIGCONT")
    child.kill("SIGKILL")
  }
  children.clear()
})

function readFirstJsonLine(child, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let buffer = ""
    let timer
    const settle = (action) => {
      clearTimeout(timer)
      child.stdout?.removeAllListeners("data")
      action()
    }
    timer = setTimeout(
      () => settle(() => reject(new Error(`no output line: ${buffer}`))),
      timeoutMs,
    )
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk) => {
      buffer += chunk
      const index = buffer.indexOf("\n")
      if (index === -1) return
      const line = buffer.slice(0, index)
      settle(() => resolve(JSON.parse(line)))
    })
  })
}

function spawnOwn(code) {
  const child = spawn(process.execPath, ["-e", code], { stdio: "ignore" })
  children.add(child)
  const pid = child.pid
  if (pid === undefined) throw new Error("child had no pid")
  return { child, pid }
}

describe("acceptance harness process liveness probe", () => {
  it("reports a live child as running", async () => {
    const { pid } = spawnOwn("setInterval(() => {}, 1000)")

    expect(await processRunState(pid)).toBe("running")
    expect(await isProcessGone(pid)).toBe(false)
  })

  it("reports a process that already exited as gone", async () => {
    const { child, pid } = spawnOwn("process.exit(0)")
    const exited = new Promise((resolve) => child.once("exit", resolve))

    await exited

    expect(await processRunState(pid)).toBe("gone")
    expect(await isProcessGone(pid)).toBe(true)
  })

  it.skipIf(process.platform === "win32")(
    "reports a zombie as gone without relying on one platform's process table (Windows has no zombies)",
    async () => {
      const parent = spawn(process.execPath, [ZOMBIE_FIXTURE], {
        stdio: ["ignore", "pipe", "ignore"],
      })
      children.add(parent)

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

  it("reports a live process owned by another user as running", async () => {
    // pid 1 belongs to another user on a normal host: `kill(1, 0)` throws EPERM there,
    // which says "not allowed", never "gone". The process is alive either way.
    // Skipped only where `ps` cannot read pid 1's state at all.
    const windows = process.platform === "win32"
    const readable =
      windows ||
      (await new Promise((resolve) => {
        execFile("ps", ["-o", "stat=", "-p", "1"], (error, stdout) =>
          resolve(error === null && stdout.trim().length > 0),
        )
      }))
    if (!readable) return

    const foreignPid = windows ? 4 : 1
    expect(await processRunState(foreignPid)).toBe("running")
    expect(await isProcessGone(foreignPid)).toBe(false)
  })

  it("reports a pid that never existed as gone", async () => {
    // Just above the default Linux pid_max, so it cannot be a live pid in practice.
    const absentPid = 2 ** 22 - 1
    // Guard the premise: the assertion below means nothing if this host has such a process.
    const listed = await new Promise((resolve) => {
      execFile("ps", ["-p", String(absentPid)], (error) => resolve(error === null))
    })
    expect(listed).toBe(false)

    expect(await processRunState(absentPid)).toBe("gone")
    expect(await isProcessGone(absentPid)).toBe(true)
  })
})
