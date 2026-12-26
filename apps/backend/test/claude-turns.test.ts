import type { ModelSelection, ProviderEvent, TurnItem } from "@aivora/contracts"
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import {
  type ClaudeQuery,
  type ClaudeQueryFn,
  createClaudeAdapter,
} from "../src/providers/claude/claude-adapter.ts"
import { ClaudeEventMapper, SESSION_NOT_FOUND } from "../src/providers/claude/claude-events.ts"

type Message = Record<string, unknown>
type Mapped = ReturnType<ClaudeEventMapper["map"]>

const SELECTION: ModelSelection = { provider: "claude", model: "claude-opus-5-5", options: [] }

function mapped(mapper: ClaudeEventMapper, message: Message): Mapped {
  return mapper.map(message as never)
}

function assistant(id: string, content: readonly Message[], extra: Message = {}): Message {
  return {
    type: "assistant",
    message: { id, role: "assistant", content, model: "claude-opus-5-5" },
    parent_tool_use_id: null,
    ...extra,
  }
}

function text(value: string): Message {
  return { type: "text", text: value }
}

function result(extra: Message = {}): Message {
  return { type: "result", subtype: "success", is_error: false, result: "", usage: {}, ...extra }
}

function runs(events: Mapped) {
  return events.flatMap((event) => (event.type === "run.updated" ? [event.run] : []))
}

function items(events: Mapped): TurnItem[] {
  return events.flatMap((event) => (event.type === "item.upserted" ? [event.item] : []))
}

describe("claude turns: whose result it is", () => {
  it("keeps the run open when the result answers another prompt", () => {
    const mapper = new ClaudeEventMapper()
    mapper.beginRun("r1", "p1")
    expect(mapped(mapper, result({ user_message_uuids: ["p0"] }))).toEqual([])
    expect(mapper.activeRun).toBe("r1")
    const events = mapped(mapper, result({ user_message_uuids: ["p0", "p1"] }))
    expect(runs(events)).toMatchObject([{ id: "r1", status: "completed" }])
  })

  it("ignores an automatic result only from a CLI known to name its prompts", () => {
    const automatic = result({ origin: { kind: "task-notification" } })
    const silent = new ClaudeEventMapper()
    silent.beginRun("r1", "p1")
    expect(runs(mapped(silent, automatic))).toMatchObject([{ status: "completed" }])

    const echoing = new ClaudeEventMapper()
    echoing.beginRun("r1", "p1")
    mapped(echoing, assistant("m1", [text("hola")], { user_message_uuid: "p1" }))
    expect(mapped(echoing, automatic)).toEqual([])
    expect(echoing.activeRun).toBe("r1")
  })
})

describe("claude turns: work after the run ended", () => {
  it("shows the answer to a finished background task without reporting a run", () => {
    const mapper = new ClaudeEventMapper()
    mapper.beginRun("r1", "p1")
    mapped(mapper, result({ user_message_uuids: ["p1"] }))
    const answer = mapped(mapper, assistant("m2", [text("terminó")]))
    expect(items(answer)).toMatchObject([{ type: "assistant_message", text: "terminó" }])
    expect(mapper.activeRun).toBeUndefined()
    const end = mapped(mapper, result({ origin: { kind: "task-notification" } }))
    expect(runs([...answer, ...end])).toEqual([])
  })

  it("keeps a message sent during that answer waiting for its own result", () => {
    const mapper = new ClaudeEventMapper()
    mapped(mapper, assistant("m1", [text("aviso")], { user_message_uuid: "p0" }))
    mapper.beginRun("r2", "p2")
    expect(mapped(mapper, result({ origin: { kind: "task-notification" } }))).toEqual([])
    expect(mapper.activeRun).toBe("r2")
    expect(runs(mapped(mapper, result({ user_message_uuids: ["p2"] })))).toMatchObject([
      { id: "r2", status: "completed" },
    ])
  })

  it("does not take a notice of the CLI for an answer", () => {
    const mapper = new ClaudeEventMapper()
    const notice = assistant("m1", [text("No response requested.")])
    const message = { ...(notice.message as Message), model: "<synthetic>" }
    expect(mapped(mapper, { ...notice, message })).toEqual([])
  })
})

describe("claude turns: subagents", () => {
  it("shows their tools and leaves the main answer alone", () => {
    const mapper = new ClaudeEventMapper()
    mapper.beginRun("r1", "p1")
    const delta = (value: string) => ({
      type: "stream_event",
      parent_tool_use_id: null,
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: value },
      },
    })
    mapped(mapper, {
      type: "stream_event",
      event: { type: "message_start", message: { id: "m1", usage: {} } },
    })
    mapped(mapper, {
      type: "stream_event",
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    })
    mapped(mapper, delta("uno "))
    const sub = mapped(
      mapper,
      assistant(
        "s1",
        [text("interno"), { type: "tool_use", id: "b1", name: "Bash", input: { command: "ls" } }],
        { parent_tool_use_id: "agent1" },
      ),
    )
    expect(items(sub)).toMatchObject([{ id: "b1", type: "command_execution" }])
    expect(mapped(mapper, delta("dos"))).toMatchObject([{ type: "item.delta", delta: "dos" }])
  })
})

describe("claude turns: failures say why and what to do", () => {
  function failure(message: Message, before?: Message) {
    const mapper = new ClaudeEventMapper()
    mapper.beginRun("r1", "p1")
    if (before !== undefined) mapped(mapper, before)
    return runs(mapped(mapper, message))[0]?.failure
  }

  it("names a session that no longer exists", () => {
    const errors = ["No conversation found with session ID: abc"]
    expect(
      failure(result({ subtype: "error_during_execution", is_error: true, errors })),
    ).toMatchObject({ code: SESSION_NOT_FOUND, retryable: true })
  })

  it("explains how to sign in", () => {
    const denied = assistant("m1", [text("Not logged in")], { error: "authentication_failed" })
    const message = failure(result({ is_error: true, result: "Not logged in" }), denied)?.message
    expect(message).toContain("Ajustes › Proveedores")
    expect(message).toContain("Not logged in")
  })

  it("leaves internal diagnostics out", () => {
    const errors = ["[ede_diagnostic] internal"]
    const message = failure(
      result({ subtype: "error_during_execution", is_error: true, errors }),
    )?.message
    expect(message).toContain("Envía el mensaje otra vez")
    expect(message).not.toContain("ede_diagnostic")
  })

  it("tells that Claude is retrying", () => {
    const mapper = new ClaudeEventMapper()
    mapper.beginRun("r1", "p1")
    const retry = { type: "system", subtype: "api_retry", attempt: 2, max_retries: 10 }
    expect(items(mapped(mapper, { ...retry, error_status: 529 }))).toMatchObject([
      {
        type: "system_notice",
        message: "Claude no pudo responder (error 529). Reintento 2 de 10.",
      },
    ])
  })
})

function controlledSdk() {
  const prompts: SDKUserMessage[] = []
  const pending: Message[] = []
  let wake: () => void = () => undefined
  let ended = false
  const emit = (message: Message) => {
    pending.push(message)
    wake()
  }
  const queryFn: ClaudeQueryFn = ({ prompt }) => {
    void (async () => {
      for await (const message of prompt) prompts.push(message)
    })()
    async function* run() {
      while (!ended) {
        const message = pending.shift()
        if (message !== undefined) yield message
        else await new Promise<void>((resolve) => (wake = resolve))
      }
    }
    return Object.assign(run(), {
      interrupt: async () => undefined,
      setPermissionMode: async () => undefined,
      initializationResult: async () => ({}),
      close: () => {
        ended = true
        wake()
      },
    }) as unknown as ClaudeQuery
  }
  return { queryFn, prompts, emit }
}

describe("claude turns: stopping", () => {
  it("confirms the stop after the turn ended, so its result cannot reach the next message", async () => {
    const sdk = controlledSdk()
    const adapter = createClaudeAdapter({ query: sdk.queryFn, env: {} })
    const seen: ProviderEvent[] = []
    void (async () => {
      for await (const event of adapter.events("t1")) seen.push(event)
    })()
    const input = { threadId: "t1", selection: SELECTION }
    await adapter.start({ ...input, cwd: process.cwd(), text: "uno" })
    await expect.poll(() => sdk.prompts.length).toBe(1)

    let confirmed = false
    const stop = adapter.interrupt("t1").then(() => {
      confirmed = true
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(confirmed).toBe(false)
    sdk.emit(
      result({
        subtype: "error_during_execution",
        is_error: true,
        errors: [],
        terminal_reason: "aborted_tools",
        user_message_uuids: [sdk.prompts[0]?.uuid],
      }),
    )
    await stop

    await adapter.sendTurn({ ...input, text: "dos" })
    await expect.poll(() => sdk.prompts.length).toBe(2)
    expect(sdk.prompts[1]?.uuid).not.toBe(sdk.prompts[0]?.uuid)
    sdk.emit(result({ user_message_uuids: [sdk.prompts[1]?.uuid] }))
    const statuses = () =>
      seen.flatMap((event) => (event.type === "run.updated" ? [event.run.status] : []))
    await expect.poll(statuses).toEqual(["running", "interrupted", "running", "completed"])
    expect(
      seen.some((event) => event.type === "item.upserted" && event.item.type === "error"),
    ).toBe(false)
    await adapter.close("t1")
  })
})
