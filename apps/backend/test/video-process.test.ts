import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createHyperframesRenderer, OFFLINE_GUARD } from "../src/videos/hyperframes.ts"
import { megabytesIn } from "../src/videos/process-group.ts"
import type { VideoTools } from "../src/videos/video-suite.ts"
import { waitUntilGone } from "./lib/liveness.ts"

const GONE_MS = 10_000
const CLI = `const { spawn } = require("node:child_process")
const { writeFileSync } = require("node:fs")
const [kind, project] = process.argv.slice(2)
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" })
writeFileSync(project + "/" + kind, String(child.pid))
if (kind === "check") {
  console.log('{"ok":true}')
  process.exit(0)
}
setInterval(() => {}, 1000)
`

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora video process "))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const pidIn = (file: string) =>
  vi.waitFor(
    () => {
      const pid = Number(readFileSync(file, "utf8"))
      expect(pid).toBeGreaterThan(0)
      return pid
    },
    { timeout: GONE_MS },
  )

describe.skipIf(process.platform === "win32")("the processes of a video", () => {
  it("are all closed when a step ends and when the video is cancelled", async () => {
    const project = join(dir, "project")
    const cli = join(dir, "cli.cjs")
    mkdirSync(project)
    writeFileSync(cli, CLI)
    const tools: VideoTools = { cli, gsap: "", browser: "", ffmpeg: "", ffprobe: "" }
    const stop = new AbortController()
    const work = createHyperframesRenderer()(
      { job: dir, project, tools, scripted: false },
      stop.signal,
      () => undefined,
    )
    work.catch(() => undefined)
    const rendering = await pidIn(join(project, "render"))
    expect(await waitUntilGone(await pidIn(join(project, "check")), GONE_MS)).toBe(true)
    stop.abort(new Error("stopped"))
    await expect(work).rejects.toThrow("stopped")
    expect(await waitUntilGone(rendering, GONE_MS)).toBe(true)
  })

  it("do not outlive the backend that started them", async () => {
    const guard = join(dir, "offline.cjs")
    const file = join(dir, "pid")
    writeFileSync(guard, OFFLINE_GUARD)
    const start = `const { pid } = require("node:child_process").spawn(process.execPath,
      ["--require", process.argv[1], "-e", "setInterval(() => {}, 1000)"],
      { detached: true, stdio: "ignore", env: { ...process.env, AIVORA_GROUP_LEADER: "1" } })
      setTimeout(() => require("node:fs").writeFileSync(process.argv[2], String(pid)), 1000)
      setInterval(() => {}, 1000)`
    const backend = spawn(process.execPath, ["-e", start, guard, file], { stdio: "ignore" })
    const leader = await pidIn(file)
    expect(await waitUntilGone(leader, 1_500)).toBe(false)
    backend.kill("SIGKILL")
    expect(await waitUntilGone(leader, GONE_MS)).toBe(true)
  })
})

describe("the memory of a video on a Mac", () => {
  it("adds up its processes and no other", () => {
    const report = `Processes: 500 total, 3 running
PhysMem: 13G used (2G wired), 900M unused.

PGRP  MEM
700   1024K
700   1.5G+
700   200M-
70    900M
`
    expect(megabytesIn(report, 700)).toBe(1737)
    expect(megabytesIn(report, 7)).toBeUndefined()
  })
})
