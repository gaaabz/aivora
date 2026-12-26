import type { ModelSelection, ProviderEvent, RuntimeMode, TurnItem } from "@aivora/contracts"
import { parseProviderEvent } from "@aivora/contracts"
import type { Options, PermissionResult } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import type { ProviderAdapter } from "../src/providers/adapter.ts"
import {
  type ClaudeQuery,
  type ClaudeQueryFn,
  type ClaudeQueryParams,
  createClaudeAdapter,
} from "../src/providers/claude/claude-adapter.ts"
import { RequestError } from "../src/providers/request-broker.ts"

type Message = Record<string, unknown>
type Turn = (options: Options, turn: number, call: FakeCall) => Promise<Message[]>

interface FakeCall {
  readonly params: ClaudeQueryParams
  readonly modes: string[]
  readonly results: PermissionResult[]
  readonly finished: Promise<void>[]
  interrupts: number
}

function deferred() {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function fakeSdk(turn: Turn) {
  const calls: FakeCall[] = []
  const queryFn: ClaudeQueryFn = (params) => {
    const closed = deferred()
    const done = Array.from({ length: 8 }, deferred)
    const call: FakeCall = {
      params,
      modes: [],
      results: [],
      finished: done.map((entry) => entry.promise),
      interrupts: 0,
    }
    calls.push(call)
    async function* run(): AsyncGenerator<Message> {
      let index = 0
      for await (const _ of params.prompt) {
        for (const message of await turn(params.options, index, call)) yield message
        done[index]?.resolve()
        index += 1
      }
    }
    const iterator = run()
    const ended = closed.promise.then(() => ({ value: undefined, done: true as const }))
    const handle = {
      [Symbol.asyncIterator]: () => handle,
      next: () => Promise.race([iterator.next(), ended]),
      interrupt: async () => {
        call.interrupts += 1
      },
      setPermissionMode: async (mode: string) => {
        if (mode === "bypassPermissions" && params.options.allowDangerouslySkipPermissions !== true)
          throw new Error("bypassPermissions was not allowed when the session was launched")
        call.modes.push(mode)
        return undefined
      },
      close: () => closed.resolve(),
      initializationResult: async () => ({}),
    }
    return handle as unknown as ClaudeQuery
  }
  return { calls, queryFn }
}

function success(): Message {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    usage: { input_tokens: 1, output_tokens: 1 },
    session_id: "s",
  }
}

const SELECTION: ModelSelection = { provider: "claude", model: "claude-opus-4-7", options: [] }

function askBash(command: string, requestId = "req-1"): Turn {
  return async (options, _turn, call) => {
    const result = await (options.canUseTool?.(
      "Bash",
      { command },
      { signal: new AbortController().signal, toolUseID: `tool-${requestId}`, requestId },
    ) as Promise<PermissionResult>)
    call.results.push(result)
    return [success()]
  }
}

class Reader {
  readonly seen: ProviderEvent[] = []
  readonly #iterator: AsyncIterator<ProviderEvent>

  constructor(adapter: ProviderAdapter, threadId: string) {
    this.#iterator = adapter.events(threadId)[Symbol.asyncIterator]()
  }

  async until(predicate: (event: ProviderEvent) => boolean): Promise<ProviderEvent> {
    for (;;) {
      const next = await this.#iterator.next()
      if (next.done) throw new Error("stream ended")
      expect(parseProviderEvent(next.value).kind).toBe("event")
      this.seen.push(next.value)
      if (predicate(next.value)) return next.value
    }
  }

  item(type: TurnItem["type"]) {
    return this.until((event) => event.type === "item.upserted" && event.item.type === type)
  }

  completed() {
    return this.until((event) => event.type === "run.updated" && event.run.status === "completed")
  }
}

async function startThread(turn: Turn, runtimeMode?: RuntimeMode, extra = {}) {
  const sdk = fakeSdk(turn)
  const adapter = createClaudeAdapter({
    query: sdk.queryFn,
    env: {},
    permissionSupport: { bypass: true, auto: true },
    ...extra,
  })
  const reader = new Reader(adapter, "t1")
  await adapter.start({
    threadId: "t1",
    cwd: process.cwd(),
    selection: SELECTION,
    text: "hola",
    ...(runtimeMode === undefined ? {} : { runtimeMode }),
  })
  const call = sdk.calls[0] as FakeCall
  return { adapter, reader, call }
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error) {
    return error instanceof RequestError ? error.code : String(error)
  }
  return undefined
}

describe("claude adapter permissions", () => {
  it("defaults to full access: bypassPermissions with the callback for questions, plans and safety", async () => {
    const { adapter, reader, call } = await startThread(async () => [success()])
    await reader.completed()
    expect(call.params.options).toMatchObject({
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      supportedDialogKinds: ["resume_return"],
    })
    expect(typeof call.params.options.canUseTool).toBe("function")
    expect(typeof call.params.options.onUserDialog).toBe("function")
    await adapter.close("t1")
  })

  it("approval-required: Bash waits on an approval_request until the user accepts (S1, S2)", async () => {
    const { adapter, reader, call } = await startThread(askBash("git status"), "approval-required")
    expect(call.params.options.permissionMode).toBe("default")
    expect(call.params.options.allowDangerouslySkipPermissions).toBeUndefined()
    const event = await reader.item("approval_request")
    expect(event.type === "item.upserted" && event.item).toMatchObject({
      status: "waiting",
      prompt: "git status",
      requestId: "req-1",
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(call.results).toEqual([])
    expect(reader.seen.some((e) => e.type === "run.updated" && e.run.status === "completed")).toBe(
      false,
    )
    await adapter.respond("t1", "req-1", { decision: "accept" })
    await reader.completed()
    expect(call.results[0]).toMatchObject({
      behavior: "allow",
      updatedInput: { command: "git status" },
    })
    expect(reader.seen).toContainEqual(
      expect.objectContaining({
        type: "request.resolved",
        requestId: "req-1",
        resolution: "resolved",
      }),
    )
    expect(await code(adapter.respond("t1", "req-1", { decision: "accept" }))).toBe(
      "already_resolved",
    )
    await adapter.close("t1")
  })

  it("interrupt cancels the pending request and the SDK receives the cancelled deny", async () => {
    const { adapter, reader, call } = await startThread(askBash("ls"), "approval-required")
    await reader.item("approval_request")
    await adapter.interrupt("t1")
    await reader.completed()
    expect(call.interrupts).toBe(1)
    expect(call.results[0]).toEqual({ behavior: "deny", message: "User cancelled tool execution." })
    expect(await code(adapter.respond("t1", "req-1", { decision: "accept" }))).toBe(
      "request_not_live",
    )
    await adapter.close("t1")
  })

  it("closing the provider process expires pending requests (S8)", async () => {
    const { adapter, reader } = await startThread(askBash("ls"), "approval-required")
    await reader.item("approval_request")
    await adapter.close("t1")
    const resolved = await reader.until((event) => event.type === "request.resolved")
    expect(resolved).toMatchObject({ requestId: "req-1", resolution: "expired" })
    expect(await code(adapter.respond("t1", "req-1", { decision: "accept" }))).toBe(
      "request_not_live",
    )
  })

  it("a mode change between turns calls setPermissionMode once; during a turn it does not (S9)", async () => {
    const { adapter, reader, call } = await startThread(async (options, turn, fake) => {
      if (turn === 0) return askBash("ls")(options, turn, fake)
      return [success()]
    }, "approval-required")
    await reader.item("approval_request")
    await adapter.sendTurn({
      threadId: "t1",
      selection: SELECTION,
      text: "mid-turn",
      runtimeMode: "auto-accept-edits",
    })
    expect(call.modes).toEqual([])
    await adapter.respond("t1", "req-1", { decision: "accept" })
    await call.finished[1]
    expect(call.modes).toEqual([])
    await adapter.sendTurn({ threadId: "t1", selection: SELECTION, text: "next" })
    await call.finished[2]
    expect(call.modes).toEqual(["acceptEdits"])
    await adapter.sendTurn({
      threadId: "t1",
      selection: SELECTION,
      text: "same",
      runtimeMode: "auto-accept-edits",
    })
    await call.finished[3]
    expect(call.modes).toEqual(["acceptEdits"])
    await adapter.sendTurn({
      threadId: "t1",
      selection: SELECTION,
      text: "plan",
      interactionMode: "plan",
    })
    await call.finished[4]
    expect(call.modes).toEqual(["acceptEdits", "plan"])
    await adapter.close("t1")
  })

  it.each([
    { from: { runtimeMode: "approval-required" } },
    { from: { interactionMode: "plan" } },
  ] as const)("switches $from to full access by resuming the session", async ({ from }) => {
    const sdk = fakeSdk(async () => [success()])
    const adapter = createClaudeAdapter({
      query: sdk.queryFn,
      env: {},
      permissionSupport: { bypass: true, auto: true },
    })
    const reader = new Reader(adapter, "t1")
    const input = { threadId: "t1", selection: SELECTION }
    const { resumeId } = await adapter.start({
      ...input,
      cwd: process.cwd(),
      text: "one",
      runtimeMode: "full-access",
      ...from,
    })
    await reader.completed()
    await adapter.sendTurn({
      ...input,
      text: "two",
      runtimeMode: "full-access",
      interactionMode: "default",
    })
    await reader.completed()
    expect(sdk.calls).toHaveLength(2)
    expect(sdk.calls[1]?.params.options).toMatchObject({
      resume: resumeId,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    })
    expect(reader.seen.filter((event) => JSON.stringify(event).includes("failed"))).toEqual([])
    await adapter.close("t1")
  })

  it("falls back when bypass is unavailable and reports the effective mode as a warning notice", async () => {
    const { adapter, reader, call } = await startThread(async () => [success()], undefined, {
      permissionSupport: { bypass: false, auto: false },
    })
    const event = await reader.item("system_notice")
    expect(call.params.options.permissionMode).toBe("default")
    expect(call.params.options.allowDangerouslySkipPermissions).toBeUndefined()
    expect(event.type === "item.upserted" && event.item).toMatchObject({
      level: "warning",
      message: expect.stringContaining("default"),
    })
    await reader.completed()
    await adapter.close("t1")
  })
})

describe("claude background work", () => {
  const tasks = (...list: Message[]): Message => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: list,
    session_id: "s",
  })
  const shell = { task_id: "b1", task_type: "local_bash", description: "pnpm dev" }

  it.each([
    ["a command left running", [tasks(shell), success()], true],
    ["a command that ended", [tasks(shell), tasks(), success()], false],
    ["only ambient tasks", [tasks({ ...shell, ambient: true }), success()], false],
    ["a change after the turn ended", [success(), tasks(shell)], true],
  ] as const)("reports %s", async (_name, messages, expected) => {
    const { adapter, reader, call } = await startThread(async () => [...messages])
    await reader.completed()
    await call.finished[0]
    expect(adapter.hasBackgroundWork?.("t1")).toBe(expected)
    await adapter.close("t1")
    expect(adapter.hasBackgroundWork?.("t1")).toBe(false)
  })

  it("announces each change once", async () => {
    const { adapter, reader, call } = await startThread(async (_options, turn) =>
      turn === 0 ? [success()] : [tasks(shell), tasks(shell), tasks(), success()],
    )
    await reader.completed()
    const seen: (boolean | undefined)[] = []
    adapter.onBackgroundWork?.("t1", () => seen.push(adapter.hasBackgroundWork?.("t1")))
    await adapter.sendTurn({ threadId: "t1", selection: SELECTION, text: "otra" })
    await reader.completed()
    await call.finished[1]
    expect(seen).toEqual([true, false])
    await adapter.close("t1")
  })

  it("announces that the work ended when the session is closed from outside", async () => {
    const { adapter, reader, call } = await startThread(async () => [tasks(shell), success()])
    await reader.completed()
    await call.finished[0]
    const seen: (boolean | undefined)[] = []
    adapter.onBackgroundWork?.("t1", () => seen.push(adapter.hasBackgroundWork?.("t1")))
    await adapter.close("t1")
    expect(seen).toEqual([false])
  })
})
