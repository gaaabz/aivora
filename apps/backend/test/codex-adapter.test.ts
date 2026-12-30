import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  ApprovalRequestItem,
  AssistantMessageItem,
  CommandExecutionItem,
  FileChangeItem,
  ProviderEvent,
  ReasoningItem,
  RequestResolvedEvent,
  RuntimeMode,
  RunUpdatedEvent,
  TurnItem,
  UserInputRequestItem,
} from "@aivora/contracts"
import { parseProviderEvent } from "@aivora/contracts"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"
import type { ProviderAdapter } from "../src/providers/adapter.ts"
import { type CodexAdapter, createCodexAdapter } from "../src/providers/codex/codex-adapter.ts"
import { normalizeFileChange } from "../src/providers/codex/codex-diff.ts"
import { codexUsage } from "../src/providers/codex/codex-items.ts"
import { probeCodexAuth, probeCodexModels } from "../src/providers/codex/codex-probe.ts"
import { JsonRpcStdioClient } from "../src/providers/codex/jsonrpc-stdio.ts"
import { createProviderRegistry } from "../src/providers/registry.ts"
import { createProviderSettingsStore } from "../src/providers/settings-store.ts"

type Message = Record<string, unknown>
type Step =
  | { readonly respond: unknown }
  | { readonly error: { readonly code: number; readonly message: string } }
  | { readonly send: Message }
  | { readonly exit: number }
  | { readonly silent: true }
  | { readonly hold: true }
type Script = Record<string, readonly (readonly Step[])[]>

const FAKE_SERVER = String.raw`
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"
const args = process.argv.slice(2)
if (args.includes("--version")) { console.log("codex-cli " + process.env.FAKE_CODEX_VERSION); process.exit(0) }
if (args.includes("--help")) { console.log("Run the app server"); process.exit(0) }
const script = JSON.parse(readFileSync(process.env.FAKE_CODEX_SCRIPT, "utf8"))
const logPath = process.env.FAKE_CODEX_LOG
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n")
const log = (message) => appendFileSync(logPath, JSON.stringify({ pid: process.pid, message }) + "\n")
const keyOf = (message) => message.method ?? "response:" + message.id
const received = (key) =>
  readFileSync(logPath, "utf8").split("\n").filter((line) => line !== "" && keyOf(JSON.parse(line).message) === key).length
const released = async () => {
  while (!existsSync(logPath + ".release")) await new Promise((resolve) => setTimeout(resolve, 20))
}
createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line)
  log(message)
  const key = keyOf(message)
  const variants = script[key]
  if (variants === undefined) {
    if (message.method !== undefined && message.id !== undefined) send({ id: message.id, result: {} })
    return
  }
  const steps = variants[Math.min(received(key) - 1, variants.length - 1)]
  for (const step of steps) {
    if ("respond" in step) send({ id: message.id, result: step.respond })
    else if ("error" in step) send({ id: message.id, error: step.error })
    else if ("send" in step) send(step.send)
    else if ("hold" in step) await released()
    else if ("exit" in step) { process.stdout.write("", () => process.exit(step.exit)); return }
  }
})
`

const root = mkdtempSync(join(tmpdir(), "aivora-codex-"))
let dirCount = 0
const adapters: ProviderAdapter[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const adapter of adapters.splice(0)) await (adapter as CodexAdapter).dispose()
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

interface Fake {
  readonly env: Record<string, string | undefined>
  readonly log: () => { pid: number; message: Message }[]
  readonly sent: (method: string) => Message[]
  readonly release: () => void
}

function fakeCodex(script: Script, version = "0.156.0"): Fake {
  dirCount += 1
  const base = mkdtempSync(join(root, `case-${dirCount}-`))
  const scriptPath = join(base, "script.json")
  const logPath = join(base, "log.jsonl")
  const serverPath = join(base, "fake-codex.mjs")
  writeFileSync(scriptPath, JSON.stringify(script))
  writeFileSync(serverPath, FAKE_SERVER)
  let binary: string
  if (process.platform === "win32") {
    binary = join(base, "codex.cmd")
    writeFileSync(binary, `@"${process.execPath}" "${serverPath}" %*\r\n`)
  } else {
    binary = join(base, "codex")
    writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${serverPath}" "$@"\n`)
    chmodSync(binary, 0o755)
  }
  const log = () =>
    existsSync(logPath)
      ? readFileSync(logPath, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as { pid: number; message: Message })
      : []
  return {
    env: {
      ...process.env,
      AIVORA_CODEX_PATH: binary,
      FAKE_CODEX_SCRIPT: scriptPath,
      FAKE_CODEX_LOG: logPath,
      FAKE_CODEX_VERSION: version,
    },
    log,
    release: () => writeFileSync(`${logPath}.release`, ""),
    sent: (method) =>
      log()
        .map((entry) => entry.message)
        .filter((message) => message.method === method),
  }
}

const MODEL = "gpt-6.1-sol"

function note(method: string, params: Message): Step {
  return { send: { jsonrpc: "2.0", method, params } }
}

function serverRequest(id: number, method: string, params: Message): Step {
  return { send: { jsonrpc: "2.0", id, method, params } }
}

const turnStarted = note("turn/started", { threadId: "thr_1", turn: { id: "turn_1" } })
const turnCompleted = note("turn/completed", {
  threadId: "thr_1",
  turn: { id: "turn_1", status: "completed" },
})

function baseScript(overrides: Script = {}): Script {
  return {
    initialize: [[{ respond: { userAgent: "codex_cli_rs/0.156.0 (test)" } }]],
    "model/list": [
      [
        {
          respond: {
            data: [
              {
                id: MODEL,
                model: MODEL,
                displayName: "GPT-6.1 Sol",
                supportedReasoningEfforts: [
                  { reasoningEffort: "low", description: "Fast" },
                  { reasoningEffort: "medium", description: "Balanced" },
                  { reasoningEffort: "high", description: "Deep" },
                ],
                defaultReasoningEffort: "high",
              },
            ],
            nextCursor: null,
          },
        },
      ],
    ],
    "account/rateLimits/read": [
      [
        {
          respond: {
            rateLimits: {
              primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 },
            },
          },
        },
      ],
    ],
    "thread/start": [[{ respond: { thread: { id: "thr_1" }, model: MODEL } }]],
    "thread/resume": [
      [{ respond: { thread: { id: "thr_1" }, model: MODEL, reasoningEffort: "low" } }],
    ],
    "turn/start": [[{ respond: { turn: { id: "turn_1", status: "inProgress" } } }, turnStarted]],
    ...overrides,
  }
}

interface Collected {
  readonly events: ProviderEvent[]
  readonly until: (
    predicate: (event: ProviderEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<void>
  readonly items: () => Map<string, TurnItem>
  readonly upserts: <T extends TurnItem>(type: T["type"]) => T[]
}

function collect(adapter: ProviderAdapter, threadId: string): Collected {
  const events: ProviderEvent[] = []
  const waiters: (() => void)[] = []
  void (async () => {
    for await (const event of adapter.events(threadId)) {
      expect(parseProviderEvent(JSON.parse(JSON.stringify(event))).kind).toBe("event")
      events.push(event)
      for (const waiter of waiters.splice(0)) waiter()
    }
  })()
  return {
    events,
    async until(predicate, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs
      while (!events.some(predicate)) {
        if (Date.now() > deadline) throw new Error("timed out waiting for an event")
        await new Promise<void>((resolve) => {
          waiters.push(resolve)
          setTimeout(resolve, 50)
        })
      }
    },
    items() {
      const items = new Map<string, TurnItem>()
      for (const event of events)
        if (event.type === "item.upserted") items.set(event.item.id, event.item)
      return items
    },
    upserts<T extends TurnItem>(type: T["type"]) {
      return events.flatMap((event) =>
        event.type === "item.upserted" && event.item.type === type ? [event.item as T] : [],
      )
    },
  }
}

async function waitForLog(fake: Fake, predicate: (message: Message) => boolean): Promise<Message> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const found = fake.log().find((entry) => predicate(entry.message))
    if (found !== undefined) return found.message
    if (Date.now() > deadline) throw new Error("timed out waiting for the fake server")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function adapterFor(fake: Fake): CodexAdapter {
  const adapter = createCodexAdapter({ env: fake.env, requestTimeoutMs: 10_000 })
  adapters.push(adapter)
  return adapter
}

const selection = (options: { id: string; value: string | boolean }[] = []) => ({
  provider: "codex" as const,
  model: MODEL,
  options,
})

const runStatus = (status: string) => (event: ProviderEvent) =>
  event.type === "run.updated" && event.run.status === status

describe("codex app-server handshake", () => {
  it("initializes once and shares the server between sessions", async () => {
    const fake = fakeCodex(
      baseScript({
        "thread/start": [
          [{ respond: { thread: { id: "thr_1" }, model: MODEL } }],
          [{ respond: { thread: { id: "thr_2" }, model: MODEL } }],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const first = await adapter.start({
      threadId: "a",
      cwd: root,
      selection: selection(),
      text: "hi",
    })
    const second = await adapter.start({
      threadId: "b",
      cwd: root,
      selection: selection(),
      text: "yo",
    })
    expect(first.resumeId).toBe("thr_1")
    expect(second.resumeId).toBe("thr_2")
    await waitForLog(
      fake,
      (message) =>
        message.method === "turn/start" && (message.params as Message).threadId === "thr_2",
    )
    const methods = fake.log().map((entry) => entry.message.method)
    expect(methods.filter((method) => method === "initialize")).toHaveLength(1)
    expect(methods.indexOf("initialized")).toBe(methods.indexOf("initialize") + 1)
    const init = fake.sent("initialize")[0]?.params as Message
    expect(init.clientInfo).toMatchObject({ name: "aivora" })
    expect(init.capabilities).toMatchObject({ experimentalApi: true })
    expect(new Set(fake.log().map((entry) => entry.pid)).size).toBe(1)
  })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntilGone(pid: number): Promise<void> {
  const deadline = Date.now() + 10_000
  while (alive(pid)) {
    if (Date.now() > deadline) throw new Error(`process ${pid} is still running`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe("closing a codex thread while it starts", () => {
  const input = { threadId: "a", cwd: root, selection: selection(), text: "hi" }

  it.each(["initialize", "thread/start", "account/rateLimits/read", "model/list"])(
    "never sends the message when closed during %s, and the next start works",
    async (method) => {
      const reply = baseScript()[method]?.[0]?.[0] as { respond: unknown }
      const fake = fakeCodex(baseScript({ [method]: [[{ hold: true }, reply], [reply]] }))
      const adapter = adapterFor(fake)
      const starting = adapter.start(input).then(
        () => "started",
        () => "closed",
      )
      await waitForLog(fake, (message) => message.method === method)
      await adapter.close("a")
      fake.release()
      expect(await starting).toBe("closed")
      expect(fake.sent("turn/start")).toHaveLength(0)
      await adapter.start({ ...input, text: "next" })
      expect(fake.sent("turn/start").map((message) => message.params)).toMatchObject([
        { input: [{ text: "next" }] },
      ])
    },
  )

  it("never sends the message when closed during a resume", async () => {
    const reply = { respond: { thread: { id: "thr_1" }, model: MODEL } }
    const fake = fakeCodex(baseScript({ "thread/resume": [[{ hold: true }, reply]] }))
    const adapter = adapterFor(fake)
    const starting = adapter.resume({ ...input, resumeId: "thr_1" }).then(
      () => "started",
      () => "closed",
    )
    await waitForLog(fake, (message) => message.method === "thread/resume")
    await adapter.close("a")
    fake.release()
    expect(await starting).toBe("closed")
    expect(fake.sent("turn/start")).toHaveLength(0)
  })
})

describe("codex threads that share a server or come back to it", () => {
  const input = { cwd: root, selection: selection() }
  const failed = runStatus("failed")
  const startedAs = (id: string): Step => ({ respond: { thread: { id }, model: MODEL } })
  const turnAs = (threadId: string, id: string): Step[] => [
    { respond: { turn: { id, status: "inProgress" } } },
    note("turn/started", { threadId, turn: { id } }),
  ]
  const sentTexts = (fake: Fake) =>
    fake.sent("turn/start").map((message) => {
      const [first] = (message.params as { input: { text: string }[] }).input
      return first?.text
    })
  const pause = () => new Promise((resolve) => setTimeout(resolve, 150))

  it("keeps a reattach that failed after a stop out of the next message", async () => {
    const fake = fakeCodex(
      baseScript({
        "turn/start": [[...turnAs("thr_1", "turn_1"), { exit: 1 }], turnAs("thr_1", "turn_2")],
        "thread/resume": [
          [{ hold: true }, { error: { code: -32000, message: "late failure" } }],
          [startedAs("thr_1")],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const before = collect(adapter, "a")
    await adapter.start({ ...input, threadId: "a", text: "one" })
    await before.until(failed)
    const old = adapter.sendTurn({ ...input, threadId: "a", text: "two" }).catch(() => undefined)
    await waitForLog(fake, (message) => message.method === "thread/resume")
    await adapter.close("a")
    const after = collect(adapter, "a")
    await adapter.resume({ ...input, threadId: "a", text: "three", resumeId: "thr_1" })
    fake.release()
    await old
    await pause()
    expect(after.events.filter((event) => event.type === "run.updated")).toMatchObject([
      { run: { status: "running" } },
    ])
    expect(sentTexts(fake)).toEqual(["one", "three"])
  })

  it("keeps the server for a conversation that is starting when the other one closes", async () => {
    const fake = fakeCodex(
      baseScript({
        "thread/start": [[startedAs("thr_1")], [{ hold: true }, startedAs("thr_2")]],
      }),
    )
    const adapter = adapterFor(fake)
    await adapter.start({ ...input, threadId: "b", text: "one" })
    const starting = adapter.start({ ...input, threadId: "a", text: "two" })
    await waitForLog(
      fake,
      (message) => message.method === "thread/start" && fake.sent("thread/start").length === 2,
    )
    await adapter.close("b")
    fake.release()
    expect(await starting).toEqual({ resumeId: "thr_2" })
    expect(sentTexts(fake)).toEqual(["one", "two"])
  })

  it("keeps the server for a conversation that is reattaching when the other one closes", async () => {
    const fake = fakeCodex(
      baseScript({
        "thread/start": [[startedAs("thr_1")], [startedAs("thr_2")]],
        "turn/start": [
          [...turnAs("thr_1", "turn_1"), { exit: 1 }],
          turnAs("thr_2", "turn_2"),
          turnAs("thr_1", "turn_3"),
        ],
        "thread/resume": [[{ hold: true }, startedAs("thr_1")]],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "a")
    await adapter.start({ ...input, threadId: "a", text: "one" })
    await seen.until(failed)
    await adapter.start({ ...input, threadId: "b", text: "two" })
    const sending = adapter.sendTurn({ ...input, threadId: "a", text: "three" })
    await waitForLog(fake, (message) => message.method === "thread/resume")
    await adapter.close("b")
    fake.release()
    await sending
    expect(seen.events.filter(failed)).toHaveLength(1)
    expect(sentTexts(fake)).toEqual(["one", "two", "three"])
  })

  it("does not end the new turn with the late end of one that was interrupted", async () => {
    const late = note("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_1", status: "interrupted" },
    })
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          turnAs("thr_1", "turn_1"),
          [
            late,
            ...turnAs("thr_1", "turn_2"),
            late,
            note("turn/completed", {
              threadId: "thr_1",
              turn: { id: "turn_2", status: "completed" },
            }),
          ],
        ],
        "turn/interrupt": [[{ respond: {} }]],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "a")
    await adapter.start({ ...input, threadId: "a", text: "one" })
    await adapter.interrupt("a")
    await adapter.sendTurn({ ...input, threadId: "a", text: "two" })
    await seen.until(runStatus("completed"))
    expect(seen.events.filter((event) => event.type === "run.updated")).toMatchObject([
      { run: { status: "running" } },
      { run: { status: "running" } },
      { run: { status: "completed" } },
    ])
  })

  it("does not end the new turn with the late end of the one that was stopped", async () => {
    const late = note("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_1", status: "interrupted" },
    })
    const fake = fakeCodex(
      baseScript({
        "thread/start": [[startedAs("thr_1")], [startedAs("thr_2")]],
        "turn/start": [
          turnAs("thr_1", "turn_1"),
          turnAs("thr_2", "turn_b"),
          [
            late,
            note("item/completed", {
              threadId: "thr_1",
              turnId: "turn_1",
              item: { id: "old", type: "agentMessage", text: "old answer" },
            }),
            ...turnAs("thr_1", "turn_2"),
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    await adapter.start({ ...input, threadId: "a", text: "one" })
    await adapter.start({ ...input, threadId: "b", text: "other" })
    await adapter.close("a")
    const after = collect(adapter, "a")
    await adapter.resume({ ...input, threadId: "a", text: "two", resumeId: "thr_1" })
    await pause()
    expect(after.events.filter((event) => event.type === "run.updated")).toMatchObject([
      { run: { status: "running" } },
    ])
    expect(JSON.stringify(after.events)).not.toContain("old answer")
  })
})

describe("codex server replacement", () => {
  it("closes the previous app-server when the settings change its environment", async () => {
    const fake = fakeCodex(
      baseScript({
        "thread/start": [
          [{ respond: { thread: { id: "thr_1" }, model: MODEL } }],
          [{ respond: { thread: { id: "thr_2" }, model: MODEL } }],
        ],
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            turnCompleted,
          ],
        ],
      }),
    )
    const settings = createProviderSettingsStore({})
    const adapter = createCodexAdapter({ env: fake.env, settings })
    adapters.push(adapter)
    const variable = (value: string) => ({
      version: 1 as const,
      providers: { codex: { environment: [{ name: "PLAIN_VAR", sensitive: false, value }] } },
    })
    settings.save(variable("one"))
    const watched = collect(adapter, "a")
    await adapter.start({ threadId: "a", cwd: root, selection: selection(), text: "hi" })
    await watched.until(runStatus("completed"))
    const [first] = new Set(fake.log().map((entry) => entry.pid))
    expect(first).toBeDefined()
    settings.save(variable("two"))
    await adapter.start({ threadId: "b", cwd: root, selection: selection(), text: "yo" })
    const pids = [...new Set(fake.log().map((entry) => entry.pid))]
    expect(pids).toHaveLength(2)
    await waitUntilGone(first as number)
    const second = pids.find((pid) => pid !== first) as number
    expect(alive(second)).toBe(true)
  })
})

describe("codex turn policy", () => {
  const cases: [RuntimeMode, unknown, string, unknown][] = [
    ["approval-required", "untrusted", "user", { type: "readOnly" }],
    ["auto-accept-edits", "on-request", "user", { type: "workspaceWrite" }],
    ["auto", "on-request", "auto_review", { type: "workspaceWrite" }],
    [
      "full-access",
      {
        granular: {
          sandbox_approval: false,
          rules: false,
          skill_approval: false,
          request_permissions: false,
          mcp_elicitations: true,
        },
      },
      "user",
      { type: "dangerFullAccess" },
    ],
  ]

  it("sends the exact policy of each runtime mode with collaboration mode and effort", async () => {
    const fake = fakeCodex(baseScript())
    const adapter = adapterFor(fake)
    await adapter.start({
      threadId: "p",
      cwd: root,
      selection: selection([{ id: "reasoningEffort", value: "low" }]),
      text: "first",
      runtimeMode: "approval-required",
      interactionMode: "plan",
    })
    for (const [mode] of cases.slice(1)) {
      await adapter.sendTurn({
        threadId: "p",
        selection: selection(),
        text: mode,
        runtimeMode: mode,
      })
    }
    await waitForLog(fake, () => fake.sent("turn/start").length === cases.length)
    const turns = fake.sent("turn/start").map((message) => message.params as Message)
    cases.forEach(([, approvalPolicy, reviewer, sandboxPolicy], index) => {
      expect(turns[index]).toMatchObject({
        approvalPolicy,
        approvalsReviewer: reviewer,
        sandboxPolicy,
      })
    })
    expect(turns[0]).toMatchObject({
      threadId: "thr_1",
      model: MODEL,
      effort: "low",
      summary: "auto",
      input: [{ type: "text", text: "first" }],
      collaborationMode: { mode: "plan", settings: { model: MODEL, reasoning_effort: "low" } },
    })
    expect(turns[1]).toMatchObject({
      effort: "high",
      collaborationMode: { mode: "default", settings: { model: MODEL, reasoning_effort: "high" } },
    })
  })

  it("defaults to full access", async () => {
    const fake = fakeCodex(baseScript())
    const adapter = adapterFor(fake)
    await adapter.start({ threadId: "d", cwd: root, selection: selection(), text: "go" })
    const turn = (await waitForLog(fake, (message) => message.method === "turn/start"))
      .params as Message
    expect(turn.sandboxPolicy).toEqual({ type: "dangerFullAccess" })
  })
})

describe("codex items", () => {
  it("streams the assistant message, separates reasoning and fails a command with exit code 1", async () => {
    const item = (method: string, value: Message) =>
      note(method, { threadId: "thr_1", turnId: "turn_1", item: value })
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            item("item/started", { type: "reasoning", id: "r1", summary: [], content: [] }),
            note("item/reasoning/summaryTextDelta", {
              threadId: "thr_1",
              itemId: "r1",
              delta: "Think",
            }),
            note("item/reasoning/summaryTextDelta", {
              threadId: "thr_1",
              itemId: "r1",
              delta: "ing",
            }),
            item("item/completed", {
              type: "reasoning",
              id: "r1",
              summary: ["Thinking"],
              content: [],
            }),
            item("item/started", { type: "agentMessage", id: "m1", text: "" }),
            note("item/agentMessage/delta", { threadId: "thr_1", itemId: "m1", delta: "Hel" }),
            note("item/agentMessage/delta", { threadId: "thr_1", itemId: "m1", delta: "lo" }),
            item("item/completed", { type: "agentMessage", id: "m1", text: "Hello" }),
            item("item/started", {
              type: "commandExecution",
              id: "c1",
              command: "npm test",
              status: "inProgress",
            }),
            note("item/commandExecution/outputDelta", {
              threadId: "thr_1",
              itemId: "c1",
              delta: "boom\n",
            }),
            note("item/commandExecution/outputDelta", {
              threadId: "thr_1",
              itemId: "c1",
              delta: "bang\n",
            }),
            item("item/completed", {
              type: "commandExecution",
              id: "c1",
              command: "npm test",
              status: "completed",
              exitCode: 1,
            }),
            item("item/completed", {
              type: "fileChange",
              id: "f1",
              status: "completed",
              changes: [
                {
                  path: "/repo/src/old.ts",
                  kind: { type: "update", move_path: "/repo/src/new.ts" },
                  diff: "@@ -1 +1 @@\n-a\n+b\n",
                },
                { path: "/repo/src/gone.ts", kind: { type: "delete" }, diff: "x\ny\n" },
              ],
            }),
            note("thread/tokenUsage/updated", {
              threadId: "thr_1",
              turnId: "turn_1",
              tokenUsage: {
                total: {
                  totalTokens: 900,
                  inputTokens: 600,
                  cachedInputTokens: 100,
                  outputTokens: 300,
                  reasoningOutputTokens: 50,
                },
                last: {
                  totalTokens: 400,
                  inputTokens: 300,
                  cachedInputTokens: 50,
                  outputTokens: 100,
                  reasoningOutputTokens: 20,
                },
                modelContextWindow: 272000,
              },
            }),
            turnCompleted,
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "i")
    await adapter.start({ threadId: "i", cwd: "/repo", selection: selection(), text: "go" })
    await seen.until(runStatus("completed"))

    const messages = seen.upserts<AssistantMessageItem>("assistant_message")
    expect(messages[0]).toMatchObject({ id: "m1", streaming: true })
    expect(messages.at(-1)).toMatchObject({
      id: "m1",
      streaming: false,
      text: "Hello",
      status: "completed",
    })
    const deltas = seen.events.flatMap((event) =>
      event.type === "item.delta" && event.itemId === "m1" ? [event.delta] : [],
    )
    expect(deltas.join("")).toBe("Hello")

    const reasoning = seen.items().get("r1") as ReasoningItem
    expect(reasoning).toMatchObject({ type: "reasoning", text: "Thinking", streaming: false })
    expect(seen.events.at(-1)).toMatchObject({ type: "run.updated", run: { status: "completed" } })

    const command = seen.items().get("c1") as CommandExecutionItem
    expect(command).toMatchObject({
      type: "command_execution",
      command: "npm test",
      status: "failed",
      exitCode: 1,
      output: "boom\nbang\n",
      outputIndicatesFailure: true,
    })

    const files = seen.upserts<FileChangeItem>("file_change")
    const renamed = files.find((file) => file.path === "src/new.ts")
    const deleted = files.find((file) => file.path === "src/gone.ts")
    expect(renamed?.diff).toContain("--- a/src/old.ts\n+++ b/src/new.ts\n")
    expect(renamed).toMatchObject({ additions: 1, deletions: 1, status: "completed" })
    expect(deleted?.diff).toBe("--- a/src/gone.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y\n")
    expect(deleted).toMatchObject({ additions: 0, deletions: 2 })

    const usage = seen.events.find((event) => event.type === "usage.updated")
    expect(usage).toMatchObject({
      usage: {
        usedTokens: 400,
        maxTokens: 272000,
        inputTokens: 300,
        cachedInputTokens: 50,
        outputTokens: 100,
        reasoningOutputTokens: 20,
      },
    })
    const limits = seen.events.find((event) => event.type === "limits.updated")
    expect(limits).toMatchObject({ limits: [{ usedPercent: 12, status: "allowed" }] })
  })

  it("carries the accumulated text in the closing upsert when the turn ends without item completion", async () => {
    const item = (method: string, value: Message) =>
      note(method, { threadId: "thr_1", turnId: "turn_1", item: value })
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            item("item/started", { type: "agentMessage", id: "m1", text: "" }),
            note("item/agentMessage/delta", { threadId: "thr_1", itemId: "m1", delta: "Hel" }),
            note("item/agentMessage/delta", { threadId: "thr_1", itemId: "m1", delta: "lo" }),
            turnCompleted,
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "i2")
    await adapter.start({ threadId: "i2", cwd: root, selection: selection(), text: "go" })
    await seen.until(runStatus("completed"))
    const message = seen.items().get("m1") as AssistantMessageItem
    expect(message).toMatchObject({ type: "assistant_message", streaming: false, text: "Hello" })
    expect(seen.events.at(-1)).toMatchObject({ type: "run.updated", run: { status: "completed" } })
    expect(seen.events.filter(runStatus("completed"))).toHaveLength(1)
  })

  it("does not regress accumulated text when the completed item carries a stale prefix", async () => {
    const item = (method: string, value: Message) =>
      note(method, { threadId: "thr_1", turnId: "turn_1", item: value })
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            item("item/started", { type: "agentMessage", id: "m1", text: "" }),
            note("item/agentMessage/delta", { threadId: "thr_1", itemId: "m1", delta: "Hello " }),
            note("item/agentMessage/delta", { threadId: "thr_1", itemId: "m1", delta: "world" }),
            item("item/completed", { type: "agentMessage", id: "m1", text: "Hello" }),
            turnCompleted,
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "i3")
    await adapter.start({ threadId: "i3", cwd: root, selection: selection(), text: "go" })
    await seen.until(runStatus("completed"))
    const message = seen.items().get("m1") as AssistantMessageItem
    expect(message).toMatchObject({ streaming: false, text: "Hello world" })
  })

  it("prefers the server context window and falls back to the catalog fixed value", () => {
    const withWindow = { total: { totalTokens: 10 }, modelContextWindow: 272_000 }
    const withoutWindow = { total: { totalTokens: 10 } }
    expect(codexUsage(withWindow, 200_000)?.maxTokens).toBe(272_000)
    expect(codexUsage(withoutWindow, 200_000)?.maxTokens).toBe(200_000)
    expect(codexUsage(withoutWindow)?.maxTokens).toBeUndefined()
  })

  it("normalizes an added file into a /dev/null diff", () => {
    expect(normalizeFileChange({ path: "a.txt", kind: { type: "add" }, diff: "one\n" })).toEqual({
      path: "a.txt",
      additions: 1,
      deletions: 0,
      diff: "--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,1 @@\n+one\n",
    })
  })
})

function approvalScript(method: string, params: Message): Script {
  return baseScript({
    "turn/start": [
      [
        { respond: { turn: { id: "turn_1", status: "inProgress" } } },
        turnStarted,
        serverRequest(900, method, {
          threadId: "thr_1",
          turnId: "turn_1",
          itemId: "c1",
          ...params,
        }),
      ],
    ],
    "response:900": [[turnCompleted]],
  })
}

async function answerApproval(script: Script, response: unknown) {
  const fake = fakeCodex(script)
  const adapter = adapterFor(fake)
  const seen = collect(adapter, "x")
  await adapter.start({ threadId: "x", cwd: root, selection: selection(), text: "go" })
  await seen.until(
    (event) => event.type === "item.upserted" && event.item.type === "approval_request",
  )
  const request = seen.upserts<ApprovalRequestItem>("approval_request")[0] as ApprovalRequestItem
  await adapter.respond("x", request.requestId, response)
  const answer = await waitForLog(
    fake,
    (message) => message.id === 900 && message.method === undefined,
  )
  return { fake, adapter, seen, request, answer }
}

describe("codex approvals", () => {
  const command = approvalScript("item/commandExecution/requestApproval", {
    command: "rm -rf build",
    reason: "cleanup",
  })

  it("publishes a waiting approval with the four options", async () => {
    const { request } = await answerApproval(command, { decision: "accept" })
    expect(request).toMatchObject({
      status: "waiting",
      requestKind: "command",
      prompt: "rm -rf build",
      reason: "cleanup",
      live: true,
    })
    expect(request.options).toEqual([
      { decision: "decline", label: "Decline" },
      { decision: "accept", label: "Approve" },
      { decision: "acceptForSession", label: "Always allow this session" },
      { decision: "cancel", label: "Cancel" },
    ])
  })

  it.each([
    ["accept", "accept"],
    ["acceptForSession", "acceptForSession"],
    ["acceptAlways", "acceptForSession"],
    ["decline", "decline"],
    ["cancel", "cancel"],
  ])("answers %s with %s", async (decision, expected) => {
    const { answer, seen, fake, adapter, request } = await answerApproval(command, { decision })
    expect(answer.result).toEqual({ decision: expected })
    await seen.until(
      (event) => event.type === "request.resolved" && event.requestId === request.requestId,
    )
    expect(
      (seen.events.find((event) => event.type === "request.resolved") as RequestResolvedEvent)
        .resolution,
    ).toBe("resolved")
    if (decision === "cancel") {
      const interrupt = await waitForLog(fake, (message) => message.method === "turn/interrupt")
      expect(interrupt.params).toEqual({ threadId: "thr_1", turnId: "turn_1" })
    }
    await expect(adapter.respond("x", request.requestId, { decision })).rejects.toThrow(
      "already_resolved",
    )
  })

  it("maps file change approvals to the file-change kind", async () => {
    const { request, answer } = await answerApproval(
      approvalScript("item/fileChange/requestApproval", { reason: "write" }),
      { decision: "decline" },
    )
    expect(request.requestKind).toBe("file-change")
    expect(answer.result).toEqual({ decision: "decline" })
  })

  it("answers permission requests with the requested permissions or an empty set", async () => {
    const permissions = { fileSystem: { write: ["/repo"] } }
    const script = approvalScript("item/permissions/requestApproval", { permissions })
    const declined = await answerApproval(script, { decision: "decline" })
    expect(declined.request.requestKind).toBe("file-change")
    expect(declined.answer.result).toEqual({ permissions: {}, scope: "turn" })
    const session = await answerApproval(script, { decision: "acceptForSession" })
    expect(session.answer.result).toEqual({ permissions, scope: "session" })
    const read = await answerApproval(
      approvalScript("item/permissions/requestApproval", {
        permissions: { fileSystem: { read: ["/etc"] } },
      }),
      { decision: "accept" },
    )
    expect(read.request.requestKind).toBe("file-read")
    expect(read.answer.result).toEqual({
      permissions: { fileSystem: { read: ["/etc"] } },
      scope: "turn",
    })
  })

  it("rejects an unknown request id as not live", async () => {
    const { adapter } = await answerApproval(command, { decision: "accept" })
    await expect(adapter.respond("x", "nope", { decision: "accept" })).rejects.toThrow(
      "request_not_live",
    )
  })
})

describe("codex attachments", () => {
  it("sends images with the turn and with a steer", async () => {
    const fake = fakeCodex(baseScript())
    const adapter = adapterFor(fake)
    const attachments = [{ name: "a.png", mimeType: "image/png" as const, data: "aGk=" }]
    await adapter.start({
      threadId: "a",
      cwd: root,
      selection: selection(),
      text: "mira",
      attachments,
    })
    await adapter.steer("a", "y esto", attachments)
    const image = { type: "image", url: "data:image/png;base64,aGk=" }
    expect(fake.sent("turn/start")).toMatchObject([
      { params: { input: expect.arrayContaining([image]) } },
    ])
    expect(fake.sent("turn/steer")).toMatchObject([
      { params: { input: expect.arrayContaining([image]) } },
    ])
  })
})

describe("codex questions", () => {
  it("returns lists of texts per question and an empty list for null", async () => {
    const fake = fakeCodex(
      approvalScript("item/tool/requestUserInput", {
        questions: [
          {
            id: "q1",
            header: "Stack",
            question: "Which ones?",
            multiSelect: true,
            isOther: true,
            options: [
              { label: "A", description: "first" },
              { label: "B", description: "second" },
            ],
          },
          { id: "q2", header: "Name", question: "Name?", options: [] },
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "q")
    await adapter.start({ threadId: "q", cwd: root, selection: selection(), text: "go" })
    await seen.until(
      (event) => event.type === "item.upserted" && event.item.type === "user_input_request",
    )
    const request = seen.upserts<UserInputRequestItem>(
      "user_input_request",
    )[0] as UserInputRequestItem
    expect(request.questions[0]).toEqual({
      id: "q1",
      header: "Stack",
      question: "Which ones?",
      options: [
        { label: "A", description: "first" },
        { label: "B", description: "second" },
      ],
      multiSelect: true,
      allowCustomAnswer: true,
    })
    await adapter.respond("q", request.requestId, { answers: { q1: ["A", "B"], q2: null } })
    const answer = await waitForLog(
      fake,
      (message) => message.id === 900 && message.method === undefined,
    )
    expect(answer.result).toEqual({ answers: { q1: { answers: ["A", "B"] }, q2: { answers: [] } } })
  })
})

describe("codex protocol robustness", () => {
  it("ignores unknown notifications and answers unknown server requests with method not found", async () => {
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            note("future/notification", { threadId: "thr_1" }),
            serverRequest(950, "future/request", { threadId: "thr_1" }),
            note("item/completed", {
              threadId: "thr_1",
              turnId: "turn_1",
              item: { type: "agentMessage", id: "m1", text: "still here" },
            }),
            turnCompleted,
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "u")
    await adapter.start({ threadId: "u", cwd: root, selection: selection(), text: "go" })
    await seen.until(runStatus("completed"))
    expect(seen.items().get("m1")).toMatchObject({ text: "still here" })
    const answer = await waitForLog(fake, (message) => message.id === 950)
    expect(answer.error).toMatchObject({ code: -32601, message: "method not found" })
  })

  it("fails a run with transport_error and retires a mute server", async () => {
    const fake = fakeCodex(
      baseScript({ "turn/start": [[{ silent: true }], [{ respond: { turn: { id: "turn_2" } } }]] }),
    )
    const request = JsonRpcStdioClient.prototype.request
    let unanswered = 0
    vi.spyOn(JsonRpcStdioClient.prototype, "request").mockImplementation(function (
      this: JsonRpcStdioClient,
      method,
      params,
      timeoutMs,
    ) {
      const mute = method === "turn/start" && unanswered++ === 0
      return request.call(this, method, params, mute ? 500 : timeoutMs)
    })
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "m")
    await adapter.start({ threadId: "m", cwd: root, selection: selection(), text: "go" })
    await seen.until(runStatus("failed"))
    const failed = seen.events.find(runStatus("failed")) as RunUpdatedEvent
    expect(failed.run.failure).toMatchObject({ class: "transport_error" })
    await adapter.sendTurn({ threadId: "m", selection: selection(), text: "again" })
    await waitForLog(fake, () => fake.sent("turn/start").length === 2)
    expect(fake.sent("initialize")).toHaveLength(2)
    expect(fake.sent("thread/resume")[0]?.params).toMatchObject({ threadId: "thr_1" })
    expect(new Set(fake.log().map((entry) => entry.pid)).size).toBe(2)
  })

  it("expires pending requests when the server dies and resumes on the next turn", async () => {
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            serverRequest(900, "item/commandExecution/requestApproval", {
              threadId: "thr_1",
              turnId: "turn_1",
              itemId: "c1",
              command: "ls",
            }),
            { exit: 1 },
          ],
          [{ respond: { turn: { id: "turn_2", status: "inProgress" } } }],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "k")
    await adapter.start({ threadId: "k", cwd: root, selection: selection(), text: "go" })
    await seen.until((event) => event.type === "request.resolved" && event.resolution === "expired")
    await seen.until(runStatus("failed"))
    const failed = seen.events.find(runStatus("failed")) as RunUpdatedEvent
    expect(failed.run.failure).toMatchObject({ class: "transport_error" })
    const request = seen.upserts<ApprovalRequestItem>("approval_request").at(-1)
    expect(request).toMatchObject({ live: false })
    await adapter.sendTurn({ threadId: "k", selection: selection(), text: "again" })
    await waitForLog(fake, () => fake.sent("turn/start").length === 2)
    expect(fake.sent("initialize")).toHaveLength(2)
    expect(fake.sent("thread/resume")[0]?.params).toMatchObject({ threadId: "thr_1" })
  })

  it("fails a run that hits the usage limit with usage_limit and resetAt", async () => {
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            note("account/rateLimits/updated", {
              rateLimits: {
                primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1900000000 },
              },
            }),
            note("turn/completed", {
              threadId: "thr_1",
              turn: {
                id: "turn_1",
                status: "failed",
                error: {
                  message: "You've hit your usage limit.",
                  codexErrorInfo: "usageLimitExceeded",
                },
              },
            }),
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "l")
    await adapter.start({ threadId: "l", cwd: root, selection: selection(), text: "go" })
    await seen.until(runStatus("failed"))
    const failed = seen.events.find(runStatus("failed")) as RunUpdatedEvent
    expect(failed.run.failure).toMatchObject({
      class: "usage_limit",
      resetAt: new Date(1900000000 * 1000).toISOString(),
    })
  })

  it("gives the client as application context of each turn and leaves the user's instructions alone", async () => {
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [{ respond: { turn: { id: "turn_1" } } }, turnStarted, turnCompleted],
          [{ exit: 1 }],
          [{ respond: { turn: { id: "turn_2" } } }],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const collected = collect(adapter, "a")
    const input = { threadId: "a", cwd: root, selection: selection(), text: "hi" }
    await adapter.start({ ...input, instructions: "ONE" })
    await collected.until(runStatus("completed"))
    await adapter.sendTurn({ ...input, instructions: "TWO" })
    await collected.until(runStatus("failed"))
    await adapter.sendTurn({ ...input, instructions: "TWO" })
    const turns = fake.sent("turn/start").map((message) => message.params as Message)
    expect(turns.map((params) => params.additionalContext)).toEqual(
      ["ONE", "TWO", "TWO"].map((value) => ({ aivora_client: { kind: "application", value } })),
    )
    expect(turns.every((params) => !JSON.stringify(params.input).includes("ONE"))).toBe(true)
    expect(fake.sent("thread/resume")).toHaveLength(1)
    for (const method of ["thread/start", "thread/resume"]) {
      expect(fake.sent(method)[0]?.params).not.toHaveProperty("developerInstructions")
    }
  })

  it("adds the memory as untrusted context and turns off only the user's Engram", async () => {
    const config = {
      mcp_servers: {
        engram: { command: "engram" },
        notes: { command: "C:\\\\tools\\\\engram.exe" },
        linear: { url: "https://mcp.linear.app" },
      },
      plugins: { "engram@engram": { enabled: true }, "other@market": { enabled: true } },
    }
    const fake = fakeCodex(baseScript({ "config/read": [[{ respond: { config } }]] }))
    const adapter = createCodexAdapter({
      env: fake.env,
      tools: {
        ownsMemory: true,
        definitions: [],
        call: async () => ({ ok: true, text: "" }),
        cancel: () => undefined,
      },
    })
    adapters.push(adapter)
    const input = { threadId: "a", cwd: root, selection: selection(), text: "hi" }
    await adapter.start({ ...input, memory: "REMEMBERED" })
    expect(fake.sent("thread/start")[0]?.params).toMatchObject({
      config: {
        "mcp_servers.engram.enabled": false,
        "mcp_servers.notes.enabled": false,
        "plugins.engram@engram.enabled": false,
      },
    })
    expect(JSON.stringify(fake.sent("thread/start"))).not.toContain("linear")
    expect(fake.sent("turn/start")[0]?.params).toMatchObject({
      additionalContext: { aivora_memory: { kind: "untrusted", value: "REMEMBERED" } },
    })
  })

  it("keeps Codex from adding effort updates, which make it end the turn early", async () => {
    const fake = fakeCodex(baseScript())
    const adapter = adapterFor(fake)
    const input = { cwd: root, selection: selection(), text: "hi" }
    await adapter.start({ ...input, threadId: "a" })
    await adapter.resume({ ...input, threadId: "b", resumeId: "thr_old" })
    for (const method of ["thread/start", "thread/resume"]) {
      expect(fake.sent(method)[0]?.params).toMatchObject({
        config: { "features.reasoning_effort_override": false },
      })
    }
  })

  it("names the model the account rejects, in Spanish", async () => {
    const fake = fakeCodex(
      baseScript({
        "turn/start": [
          [
            { respond: { turn: { id: "turn_1", status: "inProgress" } } },
            turnStarted,
            note("turn/completed", {
              threadId: "thr_1",
              turn: {
                id: "turn_1",
                status: "failed",
                error: {
                  message:
                    "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.",
                  codexErrorInfo: "modelNotFound",
                },
              },
            }),
          ],
        ],
      }),
    )
    const adapter = adapterFor(fake)
    const seen = collect(adapter, "m")
    await adapter.start({ threadId: "m", cwd: root, selection: selection(), text: "go" })
    await seen.until(runStatus("failed"))
    const failed = seen.events.find(runStatus("failed")) as RunUpdatedEvent
    expect(failed.run.failure).toEqual({
      class: "provider_error",
      code: "modelNotFound",
      message: `Tu cuenta de Codex no admite el modelo «${MODEL}». Elige otro para continuar.`,
    })
  })

  it("resumes a stored thread with thread/resume", async () => {
    const fake = fakeCodex(baseScript())
    const adapter = adapterFor(fake)
    const handle = await adapter.resume({
      threadId: "r",
      cwd: root,
      selection: selection(),
      resumeId: "thr_1",
      text: "continue",
    })
    expect(handle.resumeId).toBe("thr_1")
    const turn = (await waitForLog(fake, (message) => message.method === "turn/start"))
      .params as Message
    expect(fake.sent("thread/start")).toHaveLength(0)
    expect(turn.effort).toBe("low")
  })
})

describe("codex history injection", () => {
  it("opens the thread without a turn, injects items and only then starts the turn", async () => {
    const fake = fakeCodex(baseScript({ "thread/inject_items": [[{ respond: {} }]] }))
    const adapter = adapterFor(fake)
    await adapter.start({
      threadId: "h",
      cwd: root,
      selection: selection(),
      text: "sigue",
      deferTurn: true,
    })
    expect(fake.sent("turn/start")).toHaveLength(0)
    const inject = adapter.injectHistory
    if (inject === undefined) throw new Error("injectHistory is not implemented")
    await inject("h", {
      coverage: "COVERAGE",
      messages: [
        { role: "user", text: "USER BLOCK" },
        { role: "assistant", text: "ASSISTANT BLOCK" },
      ],
    })
    const injected = fake.sent("thread/inject_items")
    expect(injected).toHaveLength(1)
    expect(injected[0]?.params).toEqual({
      threadId: "thr_1",
      items: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "COVERAGE" }],
        },
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "USER BLOCK" }],
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "ASSISTANT BLOCK" }],
        },
      ],
    })
    expect(fake.sent("turn/start")).toHaveLength(0)
    await adapter.sendTurn({ threadId: "h", selection: selection(), text: "sigue" })
    expect(fake.sent("turn/start")).toHaveLength(1)
  })

  it("propagates the method-not-found code so the caller can fall back to inline", async () => {
    const fake = fakeCodex(
      baseScript({
        "thread/inject_items": [[{ error: { code: -32601, message: "method not found" } }]],
      }),
    )
    const adapter = adapterFor(fake)
    await adapter.start({
      threadId: "h2",
      cwd: root,
      selection: selection(),
      text: "sigue",
      deferTurn: true,
    })
    const inject = adapter.injectHistory
    if (inject === undefined) throw new Error("injectHistory is not implemented")
    await expect(inject("h2", { coverage: "COVERAGE", messages: [] })).rejects.toMatchObject({
      code: -32601,
    })
  })
})

describe("codex probe", () => {
  it("reports an unauthenticated account", async () => {
    const fake = fakeCodex(
      baseScript({ "account/read": [[{ respond: { account: null, requiresOpenaiAuth: true } }]] }),
    )
    const result = await probeCodexAuth({ env: fake.env })
    expect(result).toEqual({ status: "unauthenticated" })
  })

  it("labels ChatGPT and API key accounts", async () => {
    const chatgpt = fakeCodex(
      baseScript({
        "account/read": [
          [
            {
              respond: {
                account: { type: "chatgpt", email: "a@b.c", planType: "pro" },
                requiresOpenaiAuth: true,
              },
            },
          ],
        ],
      }),
    )
    expect(await probeCodexAuth({ env: chatgpt.env })).toEqual({
      status: "authenticated",
      accountLabel: "ChatGPT Pro",
      limits: [
        {
          label: "5h",
          status: "allowed",
          usedPercent: 12,
          resetsAt: new Date(1900000000 * 1000).toISOString(),
        },
      ],
    })
    const apiKey = fakeCodex(
      baseScript({
        "account/read": [[{ respond: { account: { type: "apiKey" }, requiresOpenaiAuth: true } }]],
      }),
    )
    expect(await probeCodexAuth({ env: apiKey.env })).toEqual({
      status: "authenticated",
      accountLabel: "OpenAI API Key",
      limits: [],
    })
  })

  it("pages model/list into models with a reasoning effort select", async () => {
    const fake = fakeCodex(
      baseScript({
        "model/list": [
          [
            {
              respond: {
                data: [
                  {
                    id: "m1",
                    model: "m1",
                    displayName: "M1",
                    supportedReasoningEfforts: [
                      { reasoningEffort: "low" },
                      { reasoningEffort: "high" },
                    ],
                    defaultReasoningEffort: "high",
                  },
                ],
                nextCursor: "next",
              },
            },
          ],
          [{ respond: { data: [{ id: "m2", model: "m2", displayName: "M2" }], nextCursor: null } }],
        ],
      }),
    )
    const models = await probeCodexModels({ env: fake.env })
    expect(models.map((model) => model.slug)).toEqual(["m1", "m2"])
    expect(models[0]?.optionDescriptors?.[0]).toMatchObject({
      type: "select",
      id: "reasoningEffort",
      currentValue: "high",
      options: [
        { id: "low", label: "low" },
        { id: "high", label: "high", isDefault: true },
      ],
    })
    expect(fake.sent("model/list")[1]?.params).toMatchObject({ cursor: "next" })
  })

  it("registers the codex probe: unauthenticated and unsupported 0.150.0", async () => {
    const fake = fakeCodex(
      baseScript({ "account/read": [[{ respond: { account: null, requiresOpenaiAuth: true } }]] }),
      "0.150.0",
    )
    const registry = createProviderRegistry({
      env: fake.env,
      binaries: { codex: fake.env.AIVORA_CODEX_PATH as string },
      disabled: ["claude"],
    })
    const statuses = await registry.refresh("codex")
    const codex = statuses.find((status) => status.id === "codex")
    expect(codex).toMatchObject({
      version: "0.150.0",
      status: "error",
      auth: "unauthenticated",
      message: "Codex CLI no tiene sesión iniciada. Iníciala en Ajustes › Proveedores.",
      compatibility: { status: "unsupported" },
    })
  })
})

describe("Aivora's tools in Codex", () => {
  const DEFINITION = {
    name: "create_design",
    description: "Draw",
    inputSchema: { type: "object" },
  }
  const ASK = { ...DEFINITION, name: "ask_person", description: "Ask" }
  const DIRECT = [
    ASK,
    ...["prepare_piece", "look_at_image", "look_at_video"].map((name) => ({ ...DEFINITION, name })),
  ]

  const SAVED = '{"imageId":"img-1"}'

  it.each([
    {
      tool: "look_at_image",
      namespace: "aivora",
      contentItems: [
        { type: "inputText", text: SAVED },
        { type: "inputImage", imageUrl: "data:image/jpeg;base64,aGk=" },
      ],
    },
    {
      tool: "prepare_piece",
      namespace: "aivora",
      contentItems: [
        { type: "inputText", text: SAVED },
        { type: "inputImage", imageUrl: "data:image/jpeg;base64,aGk=" },
      ],
    },
    {
      tool: "create_design",
      namespace: null,
      contentItems: [
        { type: "inputText", text: expect.stringMatching(/look_at_image and the id img-1/) },
      ],
    },
  ])(
    "offers $tool on thread/start and answers a call for its own conversation",
    async ({ tool, namespace, contentItems }) => {
      const calls: unknown[][] = []
      const fake = fakeCodex(
        baseScript({
          "turn/start": [
            [
              { respond: { turn: { id: "turn_1", status: "inProgress" } } },
              turnStarted,
              serverRequest(900, "item/tool/call", {
                threadId: "thr_1",
                turnId: "turn_1",
                callId: "c1",
                namespace,
                tool,
                arguments: { size: "post" },
              }),
            ],
          ],
          "response:900": [[turnCompleted]],
        }),
      )
      const adapter = createCodexAdapter({
        env: fake.env,
        tools: {
          definitions: [...DIRECT, DEFINITION],
          cancel: () => undefined,
          call: async (...args) => {
            calls.push(args)
            return { ok: true, text: SAVED, preview: "aGk=" }
          },
        },
      })
      adapters.push(adapter)
      await adapter.start({ threadId: "t1", cwd: root, selection: selection(), text: "go" })
      const answer = await waitForLog(fake, (message) => message.id === 900)
      expect(answer.result).toEqual({ contentItems, success: true })
      expect(calls).toEqual([["t1", tool, { size: "post" }]])
      expect(fake.sent("thread/start")[0]?.params).toMatchObject({
        config: { "features.code_mode.direct_only_tool_namespaces": ["aivora"] },
        dynamicTools: [
          {
            type: "namespace",
            name: "aivora",
            tools: DIRECT.map((tool) => ({ type: "function", ...tool })),
          },
          { type: "function", ...DEFINITION },
        ],
      })
    },
  )
})
