import { describe, expect, it } from "vitest"

import {
  applyItemDelta,
  describeFailure,
  type ItemDeltaEvent,
  type ItemStatus,
  isTerminalItemStatus,
  isTerminalRunStatus,
  ProviderEventParseError,
  parseProviderEvent,
  type RunStatus,
  type TurnItem,
} from "../src/index.ts"

const base = {
  id: "item-1",
  runId: "run-1",
  ordinal: 0,
  status: "completed",
  startedAt: "2026-12-05T10:00:00.000Z",
  completedAt: "2026-12-05T10:00:01.000Z",
  updatedAt: "2026-12-05T10:00:01.000Z",
}

const selection = {
  provider: "claude",
  model: "claude-opus-5-5",
  options: [
    { id: "effort", value: "high" },
    { id: "fastMode", value: true },
  ],
}

const itemExamples: Record<string, Record<string, unknown>> = {
  user_message: {
    type: "user_message",
    text: "hola",
    inputIntent: "turn_start",
    modelSwitch: { previous: selection, next: { ...selection, model: "claude-sonnet-5-5" } },
  },
  assistant_message: { type: "assistant_message", text: "hi", streaming: false },
  reasoning: { type: "reasoning", text: "thinking", streaming: true },
  command_execution: {
    type: "command_execution",
    command: "ls",
    output: "a\nb",
    exitCode: 0,
    outputIndicatesFailure: false,
  },
  file_change: {
    type: "file_change",
    path: "src/a.ts",
    additions: 3,
    deletions: 1,
    diff: "--- a/src/a.ts\n+++ b/src/a.ts",
  },
  file_search: { type: "file_search", pattern: "*.ts", results: ["src/a.ts"] },
  web_search: {
    type: "web_search",
    patterns: ["aivora"],
    results: [{ url: "https://example.com", title: "Example" }],
  },
  dynamic_tool: { type: "dynamic_tool", name: "mcp__x__y", input: { a: 1 }, output: "ok" },
  todo_list: {
    type: "todo_list",
    steps: [
      { text: "one", status: "completed" },
      { text: "two", status: "running" },
      { text: "three", status: "pending" },
    ],
  },
  proposed_plan: { type: "proposed_plan", markdown: "# Plan", streaming: false },
  approval_request: {
    type: "approval_request",
    requestId: "req-1",
    requestKind: "command",
    prompt: "rm -rf build",
    reason: "clean build",
    fullAccessOverride: "ask_rule",
    options: [
      { decision: "accept", label: "Yes" },
      { decision: "acceptForSession", label: "Yes, this session" },
      { decision: "acceptAlways", label: "Always", warning: "Applies to all sessions" },
      { decision: "decline", label: "No" },
      { decision: "cancel", label: "Cancel" },
    ],
    live: true,
  },
  user_input_request: {
    type: "user_input_request",
    requestId: "req-2",
    questions: [
      {
        id: "q1",
        header: "Resume session",
        question: "Compact it before continuing?",
        options: [
          { label: "Compact and continue", description: "Resume with a summary." },
          { label: "Keep full history", description: "Resume unchanged.", value: "keep" },
        ],
        multiSelect: false,
        allowCustomAnswer: false,
        initialAnswer: "keep",
        required: true,
      },
    ],
    answers: { q1: "Compact and continue", q2: ["a", "b"] },
  },
  compaction: { type: "compaction", summary: "summary", tokensBefore: 1000, tokensAfter: 100 },
  run_interrupt_request: {
    type: "run_interrupt_request",
    message: "Stop",
    unresponsiveAt: "2026-12-05T10:00:11.000Z",
  },
  run_interrupt_result: { type: "run_interrupt_result" },
  system_notice: { type: "system_notice", message: "heads up", level: "warning" },
  error: {
    type: "error",
    failure: {
      class: "usage_limit",
      message: "limit reached",
      code: "429",
      retryable: true,
      resetAt: "2026-12-05T15:00:00.000Z",
    },
    retry: { attempt: 1, maxAttempts: 3, retryDelayMs: 1000 },
  },
  handoff: {
    type: "handoff",
    contextHandoffId: "handoff-1",
    fromProviderIds: ["claude"],
    toProviderId: "codex",
    fromModelSelections: [selection],
    toModel: { provider: "codex", model: "gpt-6-luna", options: [] },
    strategy: "full_thread_summary",
    summary: "Provider context handoff. Thread: main.",
  },
}

const providerStatus = {
  id: "claude",
  displayName: "Claude",
  enabled: true,
  installed: true,
  version: "2.1.0",
  status: "ready",
  auth: "authenticated",
  message: "ok",
  compatibility: { status: "broken", message: "too old" },
  models: [
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      optionDescriptors: [
        {
          type: "select",
          id: "effort",
          label: "Reasoning",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "ultrathink", label: "Ultrathink", description: "Deep" },
          ],
          currentValue: "medium",
          promptInjectedValues: ["ultrathink"],
        },
        { type: "boolean", id: "fastMode", label: "Fast mode", currentValue: false },
      ],
    },
    { slug: "gpt-6-luna", name: "GPT-6 Luna", optionDescriptors: [] },
  ],
  supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
  reportsContextWindow: true,
  supportsProviderSwitching: true,
  checkedAt: "2026-12-05T10:00:00.000Z",
}

const eventExamples: Record<string, Record<string, unknown>> = {
  "provider.status": { seq: 0, type: "provider.status", provider: providerStatus },
  "run.updated": {
    seq: 1,
    type: "run.updated",
    run: {
      id: "run-1",
      status: "failed",
      updatedAt: "2026-12-05T10:00:00.000Z",
      failure: { class: "transport_error", message: "socket closed" },
    },
  },
  "item.upserted": { seq: 2, type: "item.upserted", item: { ...base, ...itemExamples.reasoning } },
  "item.delta": { seq: 3, type: "item.delta", itemId: "item-1", delta: "more" },
  "request.resolved": {
    seq: 4,
    type: "request.resolved",
    requestId: "req-1",
    resolution: "expired",
  },
  "usage.updated": {
    seq: 5,
    type: "usage.updated",
    usage: {
      usedTokens: 1200,
      maxTokens: 1_000_000,
      inputTokens: 1000,
      cachedInputTokens: 500,
      outputTokens: 200,
      reasoningOutputTokens: 50,
      autoCompactThreshold: 900_000,
      cost: { amount: 0.12, currency: "USD" },
    },
  },
  "limits.updated": {
    seq: 6,
    type: "limits.updated",
    limits: [
      { label: "5-hour", usedPercent: 42, resetsAt: "2026-12-05T15:00:00.000Z", status: "allowed" },
      { label: "7-day", status: "allowed_warning" },
    ],
  },
}

function expectParseError(input: unknown, code: ProviderEventParseError["code"]) {
  let caught: unknown
  try {
    parseProviderEvent(input)
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(ProviderEventParseError)
  expect((caught as ProviderEventParseError).code).toBe(code)
}

const OPTION_IMAGE = {
  clientId: "0b8f6d0e-7a51-4c55-9a43-2f1f0c9d1e11",
  id: "5d0c3c0a-3f0b-4a39-8f0e-6b1d2c3e4f50",
  mime: "image/png",
}

function askWith(extra: object) {
  return {
    ...base,
    ...itemExamples.user_input_request,
    questions: [
      {
        id: "q1",
        header: "Color",
        question: "Which one?",
        options: [{ label: "A", description: "", ...extra }],
        multiSelect: false,
      },
    ],
  }
}

describe("parseProviderEvent", () => {
  it.each(Object.entries(eventExamples))("accepts a %s event", (_type, example) => {
    expect(parseProviderEvent(example)).toEqual({ kind: "event", event: example })
  })

  it.each(Object.entries(itemExamples))("accepts a %s item", (_type, fields) => {
    const event = { seq: 9, type: "item.upserted", item: { ...base, ...fields } }
    expect(parseProviderEvent(event)).toEqual({ kind: "event", event })
  })

  it("accepts an item without the optional fields", () => {
    const event = {
      seq: 1,
      type: "item.upserted",
      item: {
        ...base,
        startedAt: null,
        completedAt: null,
        title: "Bash",
        type: "command_execution",
        command: "ls",
      },
    }
    expect(parseProviderEvent(event)).toEqual({ kind: "event", event })
  })

  it("accepts a run.updated carrying the run provider and instance", () => {
    const event = {
      seq: 3,
      type: "run.updated",
      run: {
        id: "run-1",
        status: "completed",
        updatedAt: "2026-12-05T10:00:00.000Z",
        providerId: "codex",
        instanceId: "codex_work",
      },
    }
    expect(parseProviderEvent(event)).toEqual({ kind: "event", event })
  })

  it("rejects a run.updated with an unknown providerId", () => {
    expectParseError(
      {
        seq: 3,
        type: "run.updated",
        run: {
          id: "run-1",
          status: "completed",
          updatedAt: "2026-12-05T10:00:00.000Z",
          providerId: "gemini",
        },
      },
      "invalid_field",
    )
  })

  it("rejects an event without seq", () => {
    expectParseError({ type: "item.delta", itemId: "item-1", delta: "x" }, "invalid_seq")
  })

  it("rejects an event with a negative seq", () => {
    expectParseError({ ...eventExamples["item.delta"], seq: -1 }, "invalid_seq")
  })

  it("rejects a non-integer seq", () => {
    expectParseError({ ...eventExamples["item.delta"], seq: 1.5 }, "invalid_seq")
  })

  it("rejects an approval decision outside the set", () => {
    const item = {
      ...base,
      ...itemExamples.approval_request,
      options: [{ decision: "maybe", label: "Maybe" }],
    }
    expectParseError({ seq: 1, type: "item.upserted", item }, "invalid_field")
  })

  it("rejects an unknown event type", () => {
    expectParseError({ seq: 1, type: "session.exploded" }, "unknown_event_type")
  })

  it("rejects a value that is not an object", () => {
    expectParseError("nope", "not_an_object")
    expectParseError(null, "not_an_object")
  })

  it("keeps the image and the color of an option", () => {
    const item = askWith({ image: OPTION_IMAGE, color: "#C8553D" })
    const event = { seq: 1, type: "item.upserted", item }
    expect(parseProviderEvent(event)).toEqual({ kind: "event", event })
  })

  it.each([
    { image: { ...OPTION_IMAGE, id: "../secret" } },
    { image: "https://example.com/a.png" },
    { color: "url(https://example.com)" },
    { color: "red" },
  ])("rejects an option with %j", (extra) => {
    expectParseError({ seq: 1, type: "item.upserted", item: askWith(extra) }, "invalid_field")
  })

  it("rejects a negative ordinal", () => {
    const item = { ...base, ...itemExamples.reasoning, ordinal: -1 }
    expectParseError({ seq: 1, type: "item.upserted", item }, "invalid_field")
  })

  it("rejects a failure message longer than 4096 characters", () => {
    const item = {
      ...base,
      ...itemExamples.error,
      failure: { class: "unknown", message: "x".repeat(4097) },
    }
    expectParseError({ seq: 1, type: "item.upserted", item }, "invalid_field")
  })

  it("names the offending path in the error", () => {
    const item = { ...base, ...itemExamples.todo_list, steps: [{ text: "a", status: "done" }] }
    try {
      parseProviderEvent({ seq: 1, type: "item.upserted", item })
      expect.unreachable()
    } catch (error) {
      expect((error as ProviderEventParseError).path).toBe("item.steps[0].status")
    }
  })

  it("ignores an item of unknown type without throwing", () => {
    const event = { seq: 7, type: "item.upserted", item: { ...base, type: "subagent", x: 1 } }
    expect(parseProviderEvent(event)).toEqual({
      kind: "ignored",
      reason: "unknown_item_type",
      seq: 7,
      itemType: "subagent",
    })
  })
})

describe("applyItemDelta", () => {
  const assistant = { ...base, ...itemExamples.assistant_message, text: "Hel" } as TurnItem
  const command = { ...base, id: "cmd", ...itemExamples.command_execution } as TurnItem
  const bare = { ...base, id: "bare", type: "command_execution", command: "ls" } as TurnItem
  const fileChange = { ...base, id: "fc", ...itemExamples.file_change } as TurnItem
  const delta = (itemId: string, text: string): ItemDeltaEvent => ({
    seq: 1,
    type: "item.delta",
    itemId,
    delta: text,
  })

  it("appends text to an assistant message", () => {
    const items = applyItemDelta([assistant], delta("item-1", "lo"))
    expect(items[0]).toEqual({ ...assistant, text: "Hello" })
  })

  it("appends to command output, starting it when absent", () => {
    expect(applyItemDelta([command], delta("cmd", "\nc"))[0]).toEqual({
      ...command,
      output: "a\nb\nc",
    })
    expect(applyItemDelta([bare], delta("bare", "x"))[0]).toEqual({ ...bare, output: "x" })
  })

  it("discards a delta on an unknown id", () => {
    const items = [assistant]
    expect(applyItemDelta(items, delta("missing", "x"))).toBe(items)
  })

  it("discards a delta on an item type that takes no text", () => {
    const items = [fileChange]
    expect(applyItemDelta(items, delta("fc", "x"))).toBe(items)
  })
})

describe("isTerminalRunStatus", () => {
  const statuses: RunStatus[] = [
    "preparing",
    "queued",
    "starting",
    "running",
    "waiting",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
  ]
  it("is true only for completed, interrupted, failed and cancelled", () => {
    expect(statuses.filter(isTerminalRunStatus)).toEqual([
      "completed",
      "interrupted",
      "failed",
      "cancelled",
    ])
  })

  it("is the end signal a simple consumer waits for on run.updated", () => {
    const events = [
      {
        seq: 1,
        type: "run.updated",
        run: { id: "run-1", status: "running", updatedAt: base.updatedAt },
      },
      {
        seq: 2,
        type: "run.updated",
        run: { id: "run-1", status: "completed", updatedAt: base.updatedAt },
      },
    ].map((event) => parseProviderEvent(event))
    const terminal = events.flatMap((parsed) =>
      parsed.kind === "event" &&
      parsed.event.type === "run.updated" &&
      isTerminalRunStatus(parsed.event.run.status)
        ? [parsed.event]
        : [],
    )
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toMatchObject({ seq: 2, run: { status: "completed" } })
  })
})

describe("isTerminalItemStatus", () => {
  const statuses: ItemStatus[] = [
    "idle",
    "pending",
    "running",
    "waiting",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ]
  it("is true only for completed, failed, cancelled and interrupted", () => {
    expect(statuses.filter(isTerminalItemStatus)).toEqual([
      "completed",
      "failed",
      "cancelled",
      "interrupted",
    ])
  })
})

describe("describeFailure", () => {
  it("maps every failure class to a copy key", () => {
    expect(
      [
        "usage_limit",
        "provider_error",
        "transport_error",
        "permission_error",
        "validation_error",
        "unknown",
      ].map((failureClass) =>
        describeFailure({
          class: failureClass as Parameters<typeof describeFailure>[0]["class"],
          message: "m",
        }),
      ),
    ).toEqual([
      "failure.usage_limit",
      "failure.provider_error",
      "failure.transport_error",
      "failure.permission_error",
      "failure.validation_error",
      "failure.unknown",
    ])
  })
})
