import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { startBackend } from "../src/backend.ts"

const BACKEND_ENTRY = fileURLToPath(new URL("../../backend/src/index.ts", import.meta.url))
const STUCK_TREE = fileURLToPath(new URL("./fixtures/stuck-tree.mjs", import.meta.url))
const NEVER_READY = fileURLToPath(new URL("./fixtures/never-ready.mjs", import.meta.url))
const LAUNCH = { token: "stop-test-token-51aa", allowedOrigins: ["http://127.0.0.1:5173"] }

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForDeath(pid: number): Promise<boolean> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && isAlive(pid)) await new Promise((next) => setTimeout(next, 25))
  return !isAlive(pid)
}

it("lets the real backend run its own shutdown instead of killing it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aivora-stop-"))
  const lines: string[] = []
  try {
    const handle = await startBackend({
      ...LAUNCH,
      entry: BACKEND_ENTRY,
      dataDir,
      onLog: (line) => lines.push(line),
    })
    await handle.stop()
    expect(await handle.exited).toEqual({ code: 0, signal: null })
    expect(lines.join("\n")).toContain("shutting down (ipc-disconnect)")
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

it.skipIf(process.platform !== "win32")(
  "ends a stuck backend together with the processes it started",
  async () => {
    const handle = await startBackend({ ...LAUNCH, entry: STUCK_TREE })
    const agentPid = await new Promise<number>((resolve) => {
      handle.onMessage((message) => resolve((message as { agentPid: number }).agentPid))
      handle.send({ type: "browser.event" } as never)
    })
    expect(isAlive(agentPid)).toBe(true)

    await handle.stop()

    expect(isAlive(handle.pid)).toBe(false)
    expect(await waitForDeath(agentPid)).toBe(true)
  },
)

it("ends a backend that was still starting when the start is cancelled", async () => {
  const cancelled = new AbortController()
  let pid = 0
  const starting = startBackend({
    ...LAUNCH,
    entry: NEVER_READY,
    signal: cancelled.signal,
    onLog: (line) => {
      pid = Number(/pid=(\d+)/.exec(line)?.[1])
      cancelled.abort()
    },
  })
  await expect(starting).rejects.toThrow()
  expect(pid).toBeGreaterThan(0)
  expect(isAlive(pid)).toBe(false)
})
