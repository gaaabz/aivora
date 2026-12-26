import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { createCodexImageSource } from "../src/images/codex-image.ts"
import { createProviderSettingsStore } from "../src/providers/settings-store.ts"

const FAKE = String.raw`
import { appendFileSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"
const plan = JSON.parse(readFileSync(process.env.FAKE_PLAN, "utf8"))
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n")
const note = (method, params) => send({ method, params: { threadId: "t", ...params } })
const answers = {
  initialize: { userAgent: "codex_cli_rs/0.179.0" },
  "account/read": { account: plan.account },
  "experimentalFeature/list": { data: [{ name: "image_generation", enabled: plan.feature }] },
  "config/read": { config: { mcp_servers: { private: {} } } },
  "thread/start": { modelProvider: plan.provider, thread: { id: "t" } },
  "account/rateLimits/read": { rateLimits: { primary: { usedPercent: 100, resetsAt: 1798761600 } } },
}
const keys = Object.keys(process.env).filter((name) => /API_KEY|OPENAI/i.test(name))
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ keys, pid: process.pid }) + "\n")
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method, params }) + "\n")
  if (id === undefined) return
  send({ id, result: answers[method] ?? {} })
  if (method !== "turn/start") return
  for (const item of plan.items) note("item/completed", { item })
  if (plan.turn) note("turn/completed", { turn: plan.turn })
})
`

const CHATGPT = { type: "chatgpt", planType: "plus" }
const BASE = {
  account: CHATGPT as unknown,
  feature: true,
  provider: "openai",
  items: [] as unknown[],
  turn: { status: "completed" } as unknown,
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-codex-image-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function source(plan: Partial<typeof BASE>, timeoutMs?: number) {
  const server = join(dir, "fake.mjs")
  const windows = process.platform === "win32"
  const binary = join(dir, windows ? "codex.cmd" : "codex")
  writeFileSync(server, FAKE)
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ ...BASE, ...plan }))
  writeFileSync(
    binary,
    windows
      ? `@"${process.execPath}" "${server}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${server}" "$@"\n`,
  )
  chmodSync(binary, 0o755)
  return createCodexImageSource({
    settings: createProviderSettingsStore(),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    env: {
      ...process.env,
      AIVORA_CODEX_PATH: binary,
      FAKE_PLAN: join(dir, "plan.json"),
      FAKE_LOG: join(dir, "log.jsonl"),
      OPENAI_API_KEY: "never",
      CODEX_API_KEY: "never",
    },
  })
}

function log(): Record<string, unknown>[] {
  return readFileSync(join(dir, "log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
}

function request(...references: string[]) {
  return {
    brief: BRIEF,
    cwd: dir,
    references,
  }
}

const BRIEF = 'Primary request: bread.\nText (verbatim):\n"Llévalo hoy"'
const { signal } = new AbortController()

describe("the image turn of Codex", () => {
  it("returns the saved file from an unprivileged, unsaved turn without API keys", async () => {
    const savedPath = join(dir, "made.png")
    writeFileSync(savedPath, "image")
    const draw = source({
      items: [{ type: "imageGeneration", status: "completed", savedPath, result: "base64" }],
    })
    expect(String(await draw(request("ref.png", "side.png"), signal))).toBe("image")
    const lines = log()
    expect(lines[0]).toMatchObject({ keys: [] })
    const paramsOf = (method: string) => lines.find((line) => line.method === method)?.params
    expect(paramsOf("thread/start")).toMatchObject({
      modelProvider: "openai",
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
      environments: [],
      config: { "mcp_servers.private.enabled": false },
    })
    expect(paramsOf("turn/start")).toMatchObject({
      input: [
        { type: "text", text: expect.stringMatching(/word for word[\s\S]*\n---\n/) },
        { type: "localImage", path: "ref.png" },
        { type: "localImage", path: "side.png" },
      ],
    })
    const { input } = paramsOf("turn/start") as { input: { text: string }[] }
    expect(input[0]?.text.endsWith(`\n${BRIEF}`)).toBe(true)
    expect(() => process.kill(lines[0]?.pid as number, 0)).toThrow()
  })

  it.each<[string, Partial<typeof BASE>]>([
    ["codex_signed_out", { account: null }],
    ["chatgpt_required", { account: { type: "apiKey" } }],
    ["chatgpt_required", { provider: "custom" }],
    ["free_plan", { account: { ...CHATGPT, planType: "free" } }],
    ["images_disabled", { feature: false }],
  ])("refuses with %s before any turn", async (code, plan) => {
    await expect(source(plan)(request(), signal)).rejects.toMatchObject({ code })
    expect(log().some((line) => line.method === "turn/start")).toBe(false)
  })

  it("explains a completed turn without an image", async () => {
    const draw = source({ items: [{ type: "agentMessage", text: "No tengo esa herramienta." }] })
    await expect(draw(request(), signal)).rejects.toMatchObject({
      code: "no_image",
      message: "Codex terminó sin crear la imagen. Motivo: No tengo esa herramienta.",
    })
  })

  it.each<[string, Partial<typeof BASE>]>([
    [
      "the image",
      {
        items: [
          {
            type: "imageGeneration",
            status: "failed",
            failure: { type: "usageLimitExceeded", resetsAt: 1798761600 },
          },
        ],
      },
    ],
    ["the turn", { turn: { status: "failed", error: { codexErrorInfo: "usageLimitExceeded" } } }],
  ])("says when the quota comes back if %s hit the limit", async (_name, plan) => {
    await expect(source(plan)(request(), signal)).rejects.toMatchObject({
      code: "no_quota",
      message: expect.stringMatching(/cupo se renueva el .*202[67]/),
    })
  })

  it("stops with the person and with the time limit", async () => {
    const waiting = { turn: null }
    const stopped = new AbortController()
    const answer = source(waiting)(request(), stopped.signal)
    setTimeout(() => stopped.abort(new Error("stop")), 300)
    await expect(answer).rejects.toThrow("stop")
    await expect(source(waiting, 1500)(request(), signal)).rejects.toMatchObject({
      code: "timed_out",
    })
  })

  it("says that Codex is missing", async () => {
    const draw = createCodexImageSource({
      settings: createProviderSettingsStore(),
      env: { AIVORA_CODEX_PATH: join(dir, "nothing") },
    })
    await expect(draw(request(), signal)).rejects.toMatchObject({ code: "codex_missing" })
  })
})
