import { fork } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, expect, it } from "vitest"
import { DATABASE_FILE, readHistory, readRecord } from "../src/database.ts"
import { removeData } from "./lib/database.ts"

const BACKEND_ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url))
const TOKEN = "orderly-shutdown-token-90ce"
const ORIGIN = "http://127.0.0.1:5173"
const FAKE_AGENT = String.raw`
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import { createInterface } from "node:readline"
if (process.argv.includes("--version")) { console.log("codex-cli 0.156.0"); process.exit(0) }
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n")
const answers = {
  initialize: { userAgent: "codex_cli_rs/0.156.0 (test)" },
  "model/list": { data: [{ id: "gpt-6.1-sol", model: "gpt-6.1-sol", displayName: "Sol", supportedReasoningEfforts: [], defaultReasoningEffort: "high" }], nextCursor: null },
  "thread/start": { thread: { id: "thr_1" }, model: "gpt-6.1-sol" },
  "turn/start": { turn: { id: "turn_1", status: "inProgress" } },
}
setInterval(() => {}, 1000)
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line)
  if (id === undefined || method === undefined) return
  send({ id, result: answers[method] ?? {} })
  if (method !== "turn/start") return
  const tool = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  writeFileSync(process.env.FAKE_AGENT_PIDS, JSON.stringify([process.pid, tool.pid]))
  send({ method: "turn/started", params: { threadId: "thr_1", turn: { id: "turn_1" } } })
})
`

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function post(port: number, path: string, body: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const call = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
      },
      (response) => {
        let text = ""
        response.on("data", (chunk) => {
          text += String(chunk)
        })
        response.on("end", () => resolve(text))
      },
    )
    call.on("error", reject)
    call.end(JSON.stringify(body))
  })
}

it.skipIf(process.platform !== "win32")(
  "saves the turn and ends the agent with its tools before it leaves",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "aivora-orderly-"))
    cleanups.push(() => removeData(dir))
    const script = join(dir, "agent.mjs")
    writeFileSync(script, FAKE_AGENT)
    const binary = join(dir, "codex.cmd")
    writeFileSync(binary, `@"${process.execPath}" "${script}" %*\r\n`)
    chmodSync(binary, 0o755)
    const pidsFile = join(dir, "pids.json")

    const backend = fork(BACKEND_ENTRY, [], {
      env: {
        ...process.env,
        AIVORA_BACKEND_TOKEN: TOKEN,
        AIVORA_ALLOWED_ORIGINS: JSON.stringify([ORIGIN]),
        AIVORA_DATA_DIR: dir,
        AIVORA_CODEX_PATH: binary,
        FAKE_AGENT_PIDS: pidsFile,
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    })
    cleanups.push(() => backend.kill("SIGKILL"))
    let stderr = ""
    backend.stderr?.on("data", (chunk) => {
      stderr += String(chunk)
    })
    const port = await new Promise<number>((resolve) => {
      backend.once("message", (message) => resolve((message as { port: number }).port))
    })
    const exited = new Promise<number | null>((resolve) => {
      backend.once("exit", (code) => resolve(code))
    })

    const answer = await post(port, "/session/prompt", {
      text: "remember this",
      selection: { provider: "codex", model: "gpt-6.1-sol", options: [] },
    })
    const deadline = Date.now() + 15_000
    while (!existsSync(pidsFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(existsSync(pidsFile), `${answer}\n${stderr}`).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const pids = JSON.parse(readFileSync(pidsFile, "utf8")) as number[]
    cleanups.push(() => {
      for (const pid of pids) if (isAlive(pid)) process.kill(pid)
    })
    expect(pids.map(isAlive)).toEqual([true, true])

    backend.disconnect()

    expect(await exited).toBe(0)
    expect(pids.map(isAlive)).toEqual([false, false])
    expect(existsSync(join(dir, `${DATABASE_FILE}-wal`))).toBe(false)
    expect(JSON.stringify(readHistory(dir, "main"))).toContain("remember this")
    expect(JSON.stringify(readRecord(dir, "session-state.json"))).toContain("thr_1")
  },
)
