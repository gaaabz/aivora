import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { build as bundle } from "esbuild"
import { createServer as createVite, preview, build as viteBuild } from "vite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

// @ts-expect-error
import { BACKEND_BUNDLE_OPTIONS, RUNTIME_BUNDLE_OPTIONS } from "../../../scripts/lib/stack.mjs"
import { closeDatabases, readRecord } from "../../backend/src/database.ts"

const ROOT = fileURLToPath(new URL("../../..", import.meta.url))
const WEB = join(ROOT, "apps/web")
const RUNNER = fileURLToPath(new URL("./fixtures/live-app-runner.cjs", import.meta.url))
const RUN_TIMEOUT_MS = 80_000
const require = createRequire(import.meta.url)

const scratch = mkdtempSync(join(tmpdir(), "aivora-live-app-"))
const hits: string[] = []
const urls: Record<string, string> = {}
const closers: (() => Promise<unknown>)[] = []
let foreign = ""

const web = {
  configFile: join(WEB, "vite.config.ts"),
  root: WEB,
  cacheDir: join(scratch, "vite"),
  logLevel: "error" as const,
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

const renderers: Record<string, () => Promise<string>> = {
  "the dev server": async () => {
    const port = await freePort()
    const server = await createVite({ ...web, server: { host: "127.0.0.1", port } })
    await server.listen()
    closers.push(() => server.close())
    await server.warmupRequest("/src/main.tsx")
    await server.waitForRequestsIdle()
    return `http://127.0.0.1:${port}`
  },
  "the build": async () => {
    const port = await freePort()
    const outDir = join(scratch, "web")
    await viteBuild({ ...web, build: { outDir, emptyOutDir: true } })
    const server = await preview({
      ...web,
      build: { outDir },
      preview: { host: "127.0.0.1", port },
    })
    closers.push(() => server.close())
    return `http://127.0.0.1:${port}`
  },
}

function seed(dir: string): void {
  mkdirSync(dir, { recursive: true })
  const at = "2026-12-22T10:00:00.000Z"
  const item = {
    runId: "run-1",
    status: "completed",
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  }
  const selection = { provider: "claude", model: "claude-opus-5-6", options: [] }
  writeFileSync(
    join(dir, "session-state.json"),
    JSON.stringify({
      thread: {
        provider: "claude",
        selection,
        cursor: 4,
        title: "Seeded",
        updatedAt: at,
        queue: [{ runId: "run-2", text: "queued-text" }],
      },
    }),
  )
  writeFileSync(
    join(dir, "session-history.json"),
    JSON.stringify({
      runs: [{ id: "run-1", status: "completed", updatedAt: at, providerId: "claude" }],
      items: [
        {
          ...item,
          id: "q",
          ordinal: 1,
          type: "user_message",
          text: "seeded-question",
          inputIntent: "turn_start",
        },
        {
          ...item,
          id: "a",
          ordinal: 2,
          type: "assistant_message",
          streaming: false,
          text: `seeded-answer [a link](https://example.com/docs)\n\n![leak](${foreign}/markdown.png?secret=1)`,
        },
      ],
    }),
  )
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function runApp(name: string, rendererUrl: string) {
  const userData = join(scratch, name)
  seed(userData)
  const nowhere = join(scratch, "no-such-cli")
  const child = spawn(require("electron") as string, [RUNNER], {
    cwd: scratch,
    env: {
      ...process.env,
      AIVORA_RENDERER_URL: rendererUrl,
      AIVORA_LIVE_USERDATA: userData,
      AIVORA_LIVE_MAIN: join(scratch, "main.cjs"),
      AIVORA_LIVE_FOREIGN: foreign,
      AIVORA_CODEX_PATH: nowhere,
      AIVORA_CLAUDE_PATH: nowhere,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let output = ""
  child.stdout.on("data", (chunk) => {
    output += String(chunk)
  })
  child.stderr.on("data", (chunk) => {
    output += String(chunk)
  })
  const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS)
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve))
  clearTimeout(timer)
  const line = output.split("\n").find((entry) => entry.startsWith("[report] "))
  if (line === undefined) throw new Error(`the app reported nothing (code ${code}):\n${output}`)
  return { code, output, userData, report: JSON.parse(line.slice("[report] ".length)) }
}

beforeAll(async () => {
  if (process.platform !== "win32") return
  const server = createServer((request, response) => {
    hits.push(request.url ?? "")
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve))
  closers.push(() => new Promise((resolve) => server.close(resolve)))
  foreign = `http://localhost:${(server.address() as AddressInfo).port}`
  const bundles = Promise.all(
    [
      { entry: "apps/desktop/src/main.ts", file: "main.cjs", options: RUNTIME_BUNDLE_OPTIONS },
      {
        entry: "apps/desktop/src/preload.ts",
        file: "preload.cjs",
        options: RUNTIME_BUNDLE_OPTIONS,
      },
      { entry: "apps/backend/src/index.ts", file: "backend.cjs", options: BACKEND_BUNDLE_OPTIONS },
    ].map(({ entry, file, options }) =>
      bundle({ ...options, entryPoints: [join(ROOT, entry)], outfile: join(scratch, file) }),
    ),
  )
  for (const [name, serve] of Object.entries(renderers)) urls[name] = await serve()
  await bundles
}, 110_000)

afterAll(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  closeDatabases()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

describe.skipIf(process.platform !== "win32")("the real app on temporary data", () => {
  it.concurrent.each(Object.keys(renderers))(
    "is protected, recovers and leaves cleanly from %s",
    async (name) => {
      const { code, output, userData, report } = await runApp(
        name.replaceAll(" ", "-"),
        urls[name] as string,
      )

      expect(report.userData).toBe(userData)
      expect(hits).toEqual([])
      expect(report.page).toMatchObject({
        foreignFetch: "blocked",
        foreignImage: "blocked",
        localImage: "allowed",
        evaluated: "blocked",
        backend: 200,
      })
      expect(report.page.markdownImages).toBeGreaterThan(0)
      const own = report.violations.filter(
        (line: string) =>
          !line.includes(foreign.replace("http://", "")) && !/eval|JavaScript URL/.test(line),
      )
      expect(own).toEqual([])
      if (name === "the dev server") expect(report.connected).toBe(true)

      expect(report.opened).toEqual(["https://example.com/docs"])
      expect(report.windows).toBe(1)

      expect(report.before).toEqual({ seen: 1, asked: 1 })
      expect(report.after).toEqual(report.before)
      expect(report.live).toMatchObject({ ok: false, refusal: { code: "nothing_to_stop" } })
      expect(report.renewed).toBe(true)
      expect(report.clients).toEqual([["before"], ["before"], ["after", "before"]])
      expect(report.lotes).toEqual([
        ["before"],
        ["before"],
        ["before"],
        ["after"],
        ["before", "after"],
      ])
      expect(report.dialogs).toEqual(["El servicio de Aivora se detuvo"])
      expect(report.atNotice).toBe(4)
      expect(report.inTray).toEqual({ destroyed: false, backend: 200 })
      expect(report.reopened).toBe(true)

      expect(code).toBe(0)
      expect(output).toContain("shutting down (ipc-disconnect)")
      expect(report.pids.filter(isAlive)).toEqual([])
      expect(readRecord(userData, "session-state.json")).toMatchObject({
        thread: { queue: [{ runId: "run-2" }], queueHeld: true },
      })
    },
    RUN_TIMEOUT_MS + 40_000,
  )
})
