import type { ItemStatus, ProviderEvent, RunStatus, TurnItem } from "@aivora/contracts"

const T0 = Date.parse("2026-01-01T10:00:00.000Z")

function at(seconds: number): string {
  return new Date(T0 + seconds * 1000).toISOString()
}

type ItemFields<T> = T extends TurnItem
  ? Omit<T, "runId" | "startedAt" | "completedAt" | "updatedAt" | "status"> & {
      readonly status?: ItemStatus
      readonly runId?: string
    }
  : never

function item(fields: ItemFields<TurnItem>, second = 0): TurnItem {
  return {
    runId: "run-1",
    status: "completed",
    startedAt: at(second),
    completedAt: null,
    updatedAt: at(second),
    ...fields,
  } as TurnItem
}

function run(id: string, status: RunStatus, second: number): ProviderEvent {
  return { seq: 0, type: "run.updated", run: { id, status, updatedAt: at(second) } }
}

function upsert(fields: ItemFields<TurnItem>, second = 0): ProviderEvent {
  return { seq: 0, type: "item.upserted", item: item(fields, second) }
}

function delta(itemId: string, text: string): ProviderEvent {
  return { seq: 0, type: "item.delta", itemId, delta: text }
}

function numbered(events: readonly ProviderEvent[], from = 1): readonly ProviderEvent[] {
  return events.map((event, index) => ({ ...event, seq: from + index }))
}

export const STREAMING_TEXT_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({ id: "u1", ordinal: 1, type: "user_message", text: "Hola", inputIntent: "turn_start" }),
  upsert({
    id: "a1",
    ordinal: 2,
    type: "assistant_message",
    text: "",
    streaming: true,
    status: "running",
  }),
  delta("a1", "Uno, "),
  delta("a1", "dos, "),
  delta("a1", "tres."),
])

export const STREAMING_TEXT_DONE_EVENTS: readonly ProviderEvent[] = numbered([
  ...STREAMING_TEXT_EVENTS,
  upsert(
    { id: "a1", ordinal: 2, type: "assistant_message", text: "Uno, dos, tres.", streaming: false },
    3,
  ),
  run("run-1", "completed", 3),
])

export const THINKING_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({
    id: "r1",
    ordinal: 1,
    type: "reasoning",
    text: "Leo el pedido",
    streaming: true,
    status: "running",
  }),
])

export const THOUGHT_TWICE_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({ id: "r1", ordinal: 1, type: "reasoning", text: "Leo el pedido", streaming: false }),
  upsert({ id: "r2", ordinal: 2, type: "reasoning", text: "Planeo los pasos", streaming: false }),
  upsert({ id: "r3", ordinal: 3, type: "reasoning", text: "", streaming: false }),
  upsert({ id: "a1", ordinal: 4, type: "assistant_message", text: "Listo", streaming: false }),
])

export const COMMAND_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({
    id: "c1",
    ordinal: 1,
    type: "command_execution",
    command: "pnpm test",
    status: "running",
  }),
  delta("c1", "1 failed\n"),
  upsert({
    id: "c1",
    ordinal: 1,
    type: "command_execution",
    command: "pnpm test",
    output: "1 failed\n",
    exitCode: 1,
    status: "failed",
  }),
  upsert({
    id: "c2",
    ordinal: 2,
    type: "command_execution",
    command: "sleep 100",
    status: "interrupted",
  }),
  upsert({
    id: "c3",
    ordinal: 3,
    type: "command_execution",
    command: "rm -rf build",
    status: "cancelled",
  }),
])

export const WORK_GROUP_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({
    id: "u1",
    ordinal: 1,
    type: "user_message",
    text: "Arreglá el test",
    inputIntent: "turn_start",
  }),
  upsert({ id: "t1", ordinal: 2, type: "dynamic_tool", name: "Read", input: { path: "a.ts" } }, 5),
  upsert({ id: "t2", ordinal: 3, type: "dynamic_tool", name: "Read", input: { path: "b.ts" } }, 10),
  upsert(
    {
      id: "f1",
      ordinal: 4,
      type: "file_change",
      path: "a.ts",
      additions: 3,
      deletions: 1,
      diff: "@@ -1 +1 @@",
    },
    20,
  ),
  upsert(
    { id: "c1", ordinal: 5, type: "command_execution", command: "pnpm test", exitCode: 0 },
    40,
  ),
  upsert(
    { id: "a1", ordinal: 6, type: "assistant_message", text: "Arreglado.", streaming: false },
    60,
  ),
  run("run-1", "completed", 65),
])

export const INTERRUPTED_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({
    id: "u1",
    ordinal: 1,
    type: "user_message",
    text: "Contá hasta mil",
    inputIntent: "turn_start",
  }),
  upsert({
    id: "a1",
    ordinal: 2,
    type: "assistant_message",
    text: "1, 2, 3",
    streaming: false,
    status: "interrupted",
  }),
  run("run-1", "interrupted", 12),
])

export const STEER_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "running", 0),
  upsert({ id: "u1", ordinal: 1, type: "user_message", text: "Hacé A", inputIntent: "turn_start" }),
  upsert({ id: "u2", ordinal: 2, type: "user_message", text: "Mejor B", inputIntent: "steer" }),
])

export const NOTICE_EVENTS: readonly ProviderEvent[] = numbered([
  upsert({
    id: "n1",
    ordinal: 1,
    type: "system_notice",
    message: "Contexto casi lleno",
    level: "warning",
  }),
  upsert({
    id: "e1",
    ordinal: 2,
    type: "error",
    failure: { class: "provider_error", message: "Sobrecargado" },
    retry: { attempt: 2, maxAttempts: 5 },
  }),
  upsert({
    id: "e2",
    ordinal: 3,
    type: "error",
    failure: { class: "transport_error", message: "Sin red" },
    retry: { attempt: 3 },
  }),
])

export const APPROVAL_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "waiting", 0),
  upsert({
    id: "ap1",
    ordinal: 1,
    type: "approval_request",
    requestId: "req-1",
    requestKind: "command",
    prompt: "pnpm install",
    reason: "Instalar dependencias",
    options: [
      { decision: "cancel", label: "Cancel" },
      { decision: "decline", label: "Decline" },
      { decision: "acceptForSession", label: "Accept for session" },
      { decision: "accept", label: "Accept" },
    ],
    live: true,
    status: "waiting",
  }),
])

export const PLAN_EVENTS: readonly ProviderEvent[] = numbered([
  run("run-1", "completed", 0),
  upsert({
    id: "t1",
    ordinal: 1,
    type: "todo_list",
    steps: [
      { text: "Leer el issue", status: "completed" },
      { text: "Escribir la tarjeta", status: "running" },
    ],
  }),
  upsert({
    id: "p1",
    ordinal: 2,
    type: "proposed_plan",
    markdown: "1. Leer el issue\n2. Escribir la tarjeta",
    streaming: false,
  }),
])
