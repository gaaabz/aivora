import { type ChildProcess, spawn } from "node:child_process"
import type {
  AssistantMessageItem,
  CommandExecutionItem,
  DynamicToolItem,
  ErrorItem,
  FileChangeItem,
  ModelSelection,
  ProviderEvent,
  ReasoningItem,
  RunUpdatedEvent,
  TurnItem,
} from "@aivora/contracts"
import { parseProviderEvent } from "@aivora/contracts"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ProviderEventStream } from "../src/providers/adapter.ts"
import {
  type ClaudeQuery,
  type ClaudeQueryFn,
  type ClaudeQueryParams,
  createClaudeAdapter,
} from "../src/providers/claude/claude-adapter.ts"
import { probeClaudeAuth } from "../src/providers/claude/claude-probe.ts"

type Message = Record<string, unknown>
type Script = (prompt: string, turn: number) => readonly Message[]

interface FakeCall {
  readonly params: ClaudeQueryParams
  readonly prompts: string[]
  readonly child: ChildProcess
  closed: boolean
}

const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
})

function gone(child: ChildProcess | undefined): boolean {
  return child !== undefined && (child.exitCode !== null || child.signalCode !== null)
}

function spawnChild(): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  })
  children.push(child)
  return child
}

function fakeSdk(script: Script, options: { crashAfter?: number | undefined } = {}) {
  const calls: FakeCall[] = []
  const queryFn: ClaudeQueryFn = (params) => {
    const call: FakeCall = { params, prompts: [], child: spawnChild(), closed: false }
    calls.push(call)
    const kill = () => {
      call.closed = true
      call.child.kill("SIGKILL")
    }
    async function* run(): AsyncGenerator<Message> {
      let turn = 0
      for await (const input of params.prompt) {
        const content = (input.message as { content: unknown }).content
        const text = typeof content === "string" ? content : JSON.stringify(content)
        call.prompts.push(text)
        if (options.crashAfter === turn) throw new Error("Claude Code process exited with code 1")
        for (const message of script(text, turn)) yield message
        turn += 1
        if (call.closed) return
      }
    }
    const iterator = run()
    const handle: ClaudeQuery = {
      [Symbol.asyncIterator]: () => iterator as AsyncIterator<never>,
      next: () => iterator.next() as Promise<IteratorResult<never>>,
      interrupt: async () => undefined,
      close: kill,
      initializationResult: async () => ({
        account: { email: "a@b.c", subscriptionType: "max", tokenSource: "claude.ai" },
        models: [
          {
            value: "claude-opus-4-7",
            displayName: "Opus",
            description: "",
            supportsEffort: true,
            supportedEffortLevels: ["low", "high", "xhigh"],
          },
        ],
      }),
    } as unknown as ClaudeQuery
    return handle
  }
  return { calls, queryFn }
}

const SELECTION: ModelSelection = { provider: "claude", model: "claude-opus-4-7", options: [] }

function withOptions(options: ModelSelection["options"]): ModelSelection {
  return { ...SELECTION, options }
}

function stream(event: Message): Message {
  return { type: "stream_event", event, parent_tool_use_id: null, uuid: "u", session_id: "s" }
}

function success(): Message {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    usage: {
      input_tokens: 10,
      cache_read_input_tokens: 20,
      cache_creation_input_tokens: 30,
      output_tokens: 40,
    },
    session_id: "s",
  }
}

function assistant(id: string, content: readonly Message[]): Message {
  return {
    type: "assistant",
    message: { id, type: "message", role: "assistant", content, usage: {} },
    parent_tool_use_id: null,
    session_id: "s",
  }
}

function toolResult(id: string, content: string, isError = false, extra?: unknown): Message {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
    },
    parent_tool_use_id: null,
    tool_use_result: extra,
    session_id: "s",
  }
}

async function collectRun(events: ProviderEventStream): Promise<ProviderEvent[]> {
  const out: ProviderEvent[] = []
  for await (const event of events) {
    expect(parseProviderEvent(event).kind).toBe("event")
    out.push(event)
    if (event.type === "run.updated" && ["completed", "failed"].includes(event.run.status)) break
  }
  return out
}

function finalItems(events: readonly ProviderEvent[]): Map<string, TurnItem> {
  const items = new Map<string, TurnItem>()
  for (const event of events)
    if (event.type === "item.upserted") items.set(event.item.id, event.item)
  return items
}

function upserts(events: readonly ProviderEvent[], id: string): TurnItem[] {
  return events.flatMap((event) =>
    event.type === "item.upserted" && event.item.id === id ? [event.item] : [],
  )
}

function lastRun(events: readonly ProviderEvent[]): RunUpdatedEvent {
  return events.filter((event) => event.type === "run.updated").at(-1) as RunUpdatedEvent
}

async function runTurn(script: Script, selection = SELECTION, text = "hola") {
  const sdk = fakeSdk(script)
  const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
  const events = adapter.events("t1")
  await adapter.start({ threadId: "t1", cwd: process.cwd(), selection, text })
  const collected = await collectRun(events)
  await adapter.close("t1")
  return { sdk, events: collected, adapter }
}

describe("claude adapter: streaming text and reasoning", () => {
  it("streams an assistant_message from streaming=true to false with the concatenated deltas", async () => {
    const { events } = await runTurn(() => [
      stream({ type: "message_start", message: { id: "m1", usage: { input_tokens: 5 } } }),
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Hola " },
      }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "mundo" },
      }),
      stream({ type: "content_block_stop", index: 0 }),
      assistant("m1", [{ type: "text", text: "Hola mundo" }]),
      success(),
    ])
    const id = "m1:text:0"
    const versions = upserts(events, id) as AssistantMessageItem[]
    expect(versions[0]?.streaming).toBe(true)
    expect(versions.at(-1)?.streaming).toBe(false)
    expect(versions.at(-1)?.status).toBe("completed")
    expect(versions.at(-1)?.text).toBe("Hola mundo")
    const deltas = events.flatMap((event) =>
      event.type === "item.delta" && event.itemId === id ? [event.delta] : [],
    )
    expect(deltas.join("")).toBe("Hola mundo")
    expect(lastRun(events).run.status).toBe("completed")
    expect(events.some((event) => event.type === "usage.updated")).toBe(true)
  })

  it("carries the accumulated text in the closing upsert when the run ends without a block stop", async () => {
    const { events } = await runTurn(() => [
      stream({ type: "message_start", message: { id: "m1", usage: { input_tokens: 5 } } }),
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Hola " },
      }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "mundo" },
      }),
      success(),
    ])
    const message = finalItems(events).get("m1:text:0") as AssistantMessageItem
    expect(message).toMatchObject({
      type: "assistant_message",
      streaming: false,
      text: "Hola mundo",
    })
    expect(events.at(-1)).toMatchObject({ type: "run.updated", run: { status: "completed" } })
    expect(
      events.filter(
        (event) =>
          event.type === "run.updated" && ["completed", "failed"].includes(event.run.status),
      ),
    ).toHaveLength(1)
  })

  it("does not erase accumulated text when the closing snapshot arrives empty", async () => {
    const { events } = await runTurn(() => [
      stream({ type: "message_start", message: { id: "m1", usage: { input_tokens: 5 } } }),
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Hola" },
      }),
      assistant("m1", [{ type: "text", text: "" }]),
      success(),
    ])
    const message = finalItems(events).get("m1:text:0") as AssistantMessageItem
    expect(message).toMatchObject({ streaming: false, text: "Hola" })
  })

  it("seeds the streaming item with the text the block starts with", async () => {
    const { events } = await runTurn(() => [
      stream({ type: "message_start", message: { id: "m1", usage: { input_tokens: 5 } } }),
      stream({
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "Hel" },
      }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "lo" },
      }),
      stream({ type: "content_block_stop", index: 0 }),
      success(),
    ])
    const versions = upserts(events, "m1:text:0") as AssistantMessageItem[]
    expect(versions[0]).toMatchObject({ streaming: true, text: "Hel" })
    expect(versions.at(-1)).toMatchObject({ streaming: false, text: "Hello" })
  })

  it("reports the catalog fixed context window as usage maxTokens", async () => {
    const sdk = fakeSdk(() => [
      stream({ type: "message_start", message: { id: "m1", usage: { input_tokens: 5 } } }),
      success(),
    ])
    const adapter = createClaudeAdapter({
      query: sdk.queryFn,
      env: {},
      contextWindowTokens: (slug) => (slug === "claude-opus-4-7" ? 200_000 : undefined),
    })
    const events = adapter.events("t-ctx")
    await adapter.start({
      threadId: "t-ctx",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "hola",
    })
    const collected = await collectRun(events)
    await adapter.close("t-ctx")
    const usage = collected.find((event) => event.type === "usage.updated")
    expect(usage).toMatchObject({ usage: { maxTokens: 200_000 } })
  })

  it("falls back to the default context window when the catalog has no fixed value", async () => {
    const sdk = fakeSdk(() => [
      stream({ type: "message_start", message: { id: "m1", usage: { input_tokens: 5 } } }),
      success(),
    ])
    const adapter = createClaudeAdapter({
      query: sdk.queryFn,
      env: {},
      contextWindowTokens: () => undefined,
    })
    const events = adapter.events("t-ctx2")
    await adapter.start({
      threadId: "t-ctx2",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "hola",
    })
    const collected = await collectRun(events)
    await adapter.close("t-ctx2")
    const usage = collected.find((event) => event.type === "usage.updated")
    expect(usage).toMatchObject({ usage: { maxTokens: 1_000_000 } })
  })

  it("creates a closed assistant_message when no partial messages arrive", async () => {
    const { events } = await runTurn(() => [
      assistant("m1", [{ type: "text", text: "entero" }]),
      success(),
    ])
    const versions = upserts(events, "m1:text:0") as AssistantMessageItem[]
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ streaming: false, status: "completed", text: "entero" })
  })

  it("streams reasoning as a separate item", async () => {
    const { events, sdk } = await runTurn(() => [
      stream({ type: "message_start", message: { id: "m1", usage: {} } }),
      stream({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
      stream({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "pienso" },
      }),
      stream({ type: "content_block_stop", index: 0 }),
      stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      stream({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "ok" } }),
      stream({ type: "content_block_stop", index: 1 }),
      success(),
    ])
    const reasoning = upserts(events, "m1:thinking:0") as ReasoningItem[]
    expect(reasoning[0]).toMatchObject({ type: "reasoning", streaming: true })
    expect(reasoning.at(-1)).toMatchObject({
      streaming: false,
      status: "completed",
      text: "pienso",
    })
    expect(finalItems(events).get("m1:text:0")?.type).toBe("assistant_message")
    const options = sdk.calls[0]?.params.options
    expect(options?.thinking).toEqual({ type: "adaptive", display: "summarized" })
    expect(options?.includePartialMessages).toBe(true)
  })

  it("does not request thinking when thinking=false", async () => {
    const { sdk } = await runTurn(
      () => [success()],
      withOptions([{ id: "thinking", value: false }]),
    )
    const options = sdk.calls[0]?.params.options
    expect(options?.thinking).toBeUndefined()
    expect(options?.settings).toMatchObject({ alwaysThinkingEnabled: false })
  })
})

describe("claude adapter: tools", () => {
  it("maps Bash ok, Bash error, Edit and an unknown MCP tool", async () => {
    const { events } = await runTurn(() => [
      assistant("m1", [
        { type: "tool_use", id: "b1", name: "Bash", input: { command: "ls" } },
        { type: "tool_use", id: "b2", name: "Bash", input: { command: "false" } },
        {
          type: "tool_use",
          id: "e1",
          name: "Edit",
          input: { file_path: "a.ts", old_string: "a\nb", new_string: "a\nc\nd" },
        },
        { type: "tool_use", id: "x1", name: "mcp__srv__thing", input: { q: 1 } },
      ]),
      toolResult("b1", "file.txt"),
      toolResult("b2", "Exit code 1", true),
      toolResult("e1", "ok"),
      toolResult("x1", "done"),
      success(),
    ])
    const items = finalItems(events)
    const running = upserts(events, "b1")[0]
    expect(running?.status).toBe("running")
    expect(items.get("b1") as CommandExecutionItem).toMatchObject({
      type: "command_execution",
      status: "completed",
      command: "ls",
      output: "file.txt",
      title: "Bash",
    })
    expect(items.get("b2")).toMatchObject({ type: "command_execution", status: "failed" })
    expect(items.get("e1") as FileChangeItem).toMatchObject({
      type: "file_change",
      status: "completed",
      path: "a.ts",
      additions: 2,
      deletions: 1,
    })
    expect(items.get("x1") as DynamicToolItem).toMatchObject({
      type: "dynamic_tool",
      name: "mcp__srv__thing",
      input: { q: 1 },
      output: "done",
      status: "completed",
    })
  })
})

describe("claude adapter: effort selection", () => {
  it("sends xhigh for ultracode", async () => {
    const { sdk } = await runTurn(
      () => [success()],
      withOptions([{ id: "effort", value: "ultracode" }]),
    )
    expect(sdk.calls[0]?.params.options.effort).toBe("xhigh")
    expect(sdk.calls[0]?.params.options.settings).toMatchObject({ ultracode: true })
  })

  it("turns ultracode on at the chosen effort and lets the switch win over a saved effort", async () => {
    const on = await runTurn(
      () => [success()],
      withOptions([
        { id: "effort", value: "high" },
        { id: "ultracode", value: true },
      ]),
    )
    expect(on.sdk.calls[0]?.params.options.effort).toBe("high")
    expect(on.sdk.calls[0]?.params.options.settings).toMatchObject({ ultracode: true })
    const off = await runTurn(
      () => [success()],
      withOptions([
        { id: "effort", value: "ultracode" },
        { id: "ultracode", value: false },
      ]),
    )
    expect(off.sdk.calls[0]?.params.options.effort).toBe("xhigh")
    expect(off.sdk.calls[0]?.params.options.settings).toMatchObject({ ultracode: false })
    const unset = await runTurn(() => [success()], withOptions([{ id: "effort", value: "high" }]))
    expect(unset.sdk.calls[0]?.params.options.settings).not.toHaveProperty("ultracode")
  })

  it("sends no effort for ultrathink and prefixes the prompt once", async () => {
    const sdk = fakeSdk(() => [success()])
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
    const events = adapter.events("t1")
    const selection = withOptions([{ id: "effort", value: "ultrathink" }])
    await adapter.start({ threadId: "t1", cwd: process.cwd(), selection, text: "hola" })
    await collectRun(events)
    await adapter.sendTurn({ threadId: "t1", selection, text: "Ultrathink: otra" })
    await collectRun(events)
    await adapter.close("t1")
    expect(sdk.calls[0]?.params.options.effort).toBeUndefined()
    expect(sdk.calls[0]?.prompts).toEqual(["Ultrathink: hola", "Ultrathink: otra"])
  })

  it("sends no effort for default and the effort otherwise", async () => {
    const plain = await runTurn(
      () => [success()],
      withOptions([{ id: "effort", value: "default" }]),
    )
    expect(plain.sdk.calls[0]?.params.options.effort).toBeUndefined()
    const high = await runTurn(() => [success()], withOptions([{ id: "effort", value: "high" }]))
    expect(high.sdk.calls[0]?.params.options.effort).toBe("high")
  })
})

describe("claude adapter: resume", () => {
  it("resumes a closed thread with resume and without sessionId", async () => {
    const sdk = fakeSdk(() => [success()])
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: { AIVORA_CLAUDE_PATH: "/x" } })
    const events = adapter.events("t1")
    const { resumeId } = await adapter.start({
      threadId: "t1",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "hola",
    })
    await collectRun(events)
    await adapter.close("t1")
    const first = sdk.calls[0]?.params.options
    expect(first?.sessionId).toBe(resumeId)
    expect(first?.resume).toBeUndefined()
    expect(first?.pathToClaudeCodeExecutable).toBe("/x")
    const again = adapter.events("t1")
    await adapter.resume({
      threadId: "t1",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "sigo",
      resumeId,
    })
    await collectRun(again)
    await adapter.close("t1")
    const second = sdk.calls[1]?.params.options
    expect(second?.resume).toBe(resumeId)
    expect(second?.sessionId).toBeUndefined()
  })
})

describe("claude adapter: failures and limits", () => {
  it("turns a rejected 429 into a usage_limit failure with an ISO resetAt and the window", async () => {
    const resetsAt = 1_900_000_000
    const { events } = await runTurn(() => [
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour" },
        session_id: "s",
      },
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour" },
        session_id: "s",
      },
      {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["API Error: 429 rate limited"],
        usage: { input_tokens: 0, output_tokens: 0 },
        session_id: "s",
      },
    ])
    const run = lastRun(events).run
    expect(run.status).toBe("failed")
    expect(run.failure).toMatchObject({
      class: "usage_limit",
      resetAt: new Date(resetsAt * 1000).toISOString(),
    })
    expect(run.failure?.message).toContain("5-hour")
    expect(events.filter((event) => event.type === "limits.updated")).toHaveLength(1)
    const error = [...finalItems(events).values()].find(
      (item) => item.type === "error",
    ) as ErrorItem
    expect(error.failure.class).toBe("usage_limit")
  })

  it("labels the 7-day window and drops a zero resetsAt", async () => {
    const { events } = await runTurn(() => [
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt: 0, rateLimitType: "seven_day" },
        session_id: "s",
      },
      {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["429"],
        usage: {},
        session_id: "s",
      },
    ])
    const failure = lastRun(events).run.failure
    expect(failure?.class).toBe("usage_limit")
    expect(failure?.resetAt).toBeUndefined()
    expect(failure?.message).toContain("7-day")
  })

  it("fails the run with an error item when the result is an error", async () => {
    const { events } = await runTurn(() => [
      {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: [`boom sk-ant-api03-SECRETSECRET ${"x".repeat(5000)}`],
        usage: {},
        session_id: "s",
      },
    ])
    const failure = lastRun(events).run.failure
    expect(failure?.class).toBe("provider_error")
    expect(failure?.message).not.toContain("SECRETSECRET")
    expect(failure?.message.length).toBeLessThanOrEqual(4096)
    expect([...finalItems(events).values()].some((item) => item.type === "error")).toBe(true)
  })
})

describe("claude adapter: child process lifecycle", () => {
  it("leaves no child process after close()", async () => {
    const { sdk } = await runTurn(() => [success()])
    const child = sdk.calls[0]?.child
    expect(child?.pid).toBeTypeOf("number")
    await expect.poll(() => gone(child), { timeout: 10_000 }).toBe(true)
  })

  it("fails with transport_error, kills the child and stays resumable when the process dies", async () => {
    const sdk = fakeSdk(() => [success()], { crashAfter: 0 })
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
    const events = adapter.events("t1")
    const { resumeId } = await adapter.start({
      threadId: "t1",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "hola",
    })
    const run = lastRun(await collectRun(events)).run
    expect(run.status).toBe("failed")
    expect(run.failure?.class).toBe("transport_error")
    const child = sdk.calls[0]?.child
    await expect.poll(() => gone(child), { timeout: 10_000 }).toBe(true)
    const again = adapter.events("t1")
    await adapter.resume({
      threadId: "t1",
      cwd: process.cwd(),
      selection: SELECTION,
      text: "x",
      resumeId,
    })
    await collectRun(again)
    await adapter.close("t1")
    expect(sdk.calls[1]?.params.options.resume).toBe(resumeId)
  })

  it("resumes the session with its context on the next turn after the process dies", async () => {
    const crash = { crashAfter: 1 as number | undefined }
    const sdk = fakeSdk(() => [success()], crash)
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
    const events = adapter.events("t1")
    const input = { threadId: "t1", selection: SELECTION }
    const { resumeId } = await adapter.start({ ...input, cwd: process.cwd(), text: "one" })
    expect(lastRun(await collectRun(events)).run.status).toBe("completed")
    await adapter.sendTurn({ ...input, text: "two" })
    expect(lastRun(await collectRun(events)).run.failure?.class).toBe("transport_error")
    crash.crashAfter = undefined

    await adapter.sendTurn({ ...input, text: "three" })
    expect(lastRun(await collectRun(events)).run.status).toBe("completed")
    expect(sdk.calls).toHaveLength(2)
    expect(sdk.calls[1]?.params.options.resume).toBe(resumeId)
    expect(sdk.calls[1]?.prompts).toEqual(["three"])

    await adapter.close("t1")
    await expect(adapter.sendTurn({ ...input, text: "four" })).rejects.toThrow("is not open")
  })

  it("starts the session again when the process dies before saying anything", async () => {
    const crash = { crashAfter: 0 as number | undefined }
    const sdk = fakeSdk(() => [success()], crash)
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
    const events = adapter.events("t1")
    const input = { threadId: "t1", selection: SELECTION }
    const { resumeId } = await adapter.start({ ...input, cwd: process.cwd(), text: "one" })
    await collectRun(events)
    crash.crashAfter = undefined
    await adapter.sendTurn({ ...input, text: "two" })
    await collectRun(events)
    expect(sdk.calls[1]?.params.options.resume).toBeUndefined()
    expect(sdk.calls[1]?.params.options.sessionId).toBe(resumeId)
    await adapter.close("t1")
  })
})

describe("claude probe", () => {
  it("receives the attachments of a turn as content blocks", async () => {
    const sdk = fakeSdk(() => [success()])
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
    const events = collectRun(adapter.events("t"))
    await adapter.resume({
      threadId: "t",
      cwd: process.cwd(),
      selection: SELECTION,
      resumeId: "s",
      text: "mira",
      attachments: [{ name: "a.png", mimeType: "image/png", data: "aGk=" }],
    })
    await events
    expect(JSON.parse(sdk.calls[0]?.prompts[0] ?? "")).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
      { type: "text", text: "mira" },
    ])
    await adapter.close("t")
  })

  it("reads the account and closes the query without sending a prompt", async () => {
    const sdk = fakeSdk(() => [])
    const auth = await probeClaudeAuth({ query: sdk.queryFn, env: {} })
    expect(auth).toMatchObject({ auth: "authenticated", email: "a@b.c", subscriptionType: "max" })
    expect(sdk.calls[0]?.prompts).toEqual([])
    expect(sdk.calls[0]?.closed).toBe(true)
  })

  it("reports unknown with an init-failed reason when initialization rejects", async () => {
    const queryFn = (() => ({
      initializationResult: () => Promise.reject(new Error("boom")),
      close: () => undefined,
    })) as unknown as ClaudeQueryFn
    await expect(probeClaudeAuth({ query: queryFn, env: {} })).resolves.toEqual({
      auth: "unknown",
      unknownReason: "init-failed",
    })
  })

  it("tells an SDK that could not be loaded from a CLI that did not start", async () => {
    const written = vi.spyOn(process.stderr, "write").mockReturnValue(true)
    const deps = {
      env: {},
      get query(): ClaudeQueryFn {
        throw Object.assign(new Error("Received undefined"), { code: "ERR_INVALID_ARG_VALUE" })
      },
    }
    const result = await probeClaudeAuth(deps)
    const logged = written.mock.calls.map(([line]) => String(line)).join("")
    written.mockRestore()
    expect(result).toEqual({ auth: "unknown", unknownReason: "load-failed" })
    expect(logged).toContain(
      "the Claude SDK could not be loaded (ERR_INVALID_ARG_VALUE: Received undefined)",
    )
  })

  it("logs why the CLI did not start without account data, credentials or environment", async () => {
    const written = vi.spyOn(process.stderr, "write").mockReturnValue(true)
    const queryFn = (() => ({
      initializationResult: () =>
        Promise.reject(
          new Error(
            "exited with code 1 for a@b.co, token=abc, private-value. stderr: account of Ana",
          ),
        ),
      close: () => undefined,
    })) as unknown as ClaudeQueryFn
    await probeClaudeAuth({ query: queryFn, env: { CUSTOM: "private-value" } })
    const logged = written.mock.calls.map(([line]) => String(line)).join("")
    written.mockRestore()
    expect(logged).toContain("the Claude CLI did not start (exited with code 1")
    expect(logged).not.toMatch(/a@b\.co|abc|private-value|Ana/)
  })

  it("reports unknown with a no-account reason when initialization has no account", async () => {
    const queryFn = (() => ({
      initializationResult: () => Promise.resolve({ models: [] }),
      close: () => undefined,
    })) as unknown as ClaudeQueryFn
    await expect(probeClaudeAuth({ query: queryFn, env: {} })).resolves.toEqual({
      auth: "unknown",
      unknownReason: "no-account",
    })
  })

  it("reports models with their supported effort", async () => {
    const sdk = fakeSdk(() => [])
    const { models } = await probeClaudeAuth({ query: sdk.queryFn, env: {} })
    expect(models?.[0]?.slug).toBe("claude-opus-4-7")
    expect(models?.[0]?.efforts).toEqual(expect.arrayContaining(["low", "high", "xhigh"]))
  })
})
