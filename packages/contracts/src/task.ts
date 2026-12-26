import { isClientId } from "./client.ts"
import { isCalendarDate } from "./lote.ts"
import { isSessionThreadId } from "./session-thread.ts"

export const TASK_LIMITS = {
  titleLength: 200,
  notesLength: 10_000,
} as const

export const TASK_EVENT_KINDS = ["created", "completed", "reopened"] as const

export const TASK_PRIORITIES = ["high", "medium", "low"] as const
export const TASK_STATUSES = ["todo", "doing", "done"] as const

export type TaskPriority = (typeof TASK_PRIORITIES)[number]
export type TaskStatus = (typeof TASK_STATUSES)[number]
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number]
export type TaskActor = "agent" | "person"

export interface TaskEvent {
  readonly kind: TaskEventKind
  readonly by: TaskActor
  readonly at: string
  readonly threadId?: string
  readonly runId?: string
}

export interface TaskContent {
  readonly title: string
  readonly notes: string
  readonly clientId?: string
  readonly dueDate?: string
  readonly priority?: TaskPriority
}

export interface Task extends TaskContent {
  readonly id: string
  readonly revision: number
  readonly threadId?: string
  readonly started?: true
  readonly history: readonly TaskEvent[]
}

interface TaskTarget {
  readonly taskId: string
  readonly revision: number
}

export type TaskCommand =
  | ({ readonly kind: "create"; readonly status?: TaskStatus } & TaskContent)
  | ({ readonly kind: "edit"; readonly status?: TaskStatus } & TaskTarget & TaskContent)
  | ({
      readonly kind: "plan"
      readonly status?: TaskStatus
      readonly priority?: TaskPriority
      readonly dueDate?: string | null
    } & TaskTarget)
  | ({ readonly kind: "complete" } & TaskTarget)
  | ({ readonly kind: "reopen" } & TaskTarget)
  | { readonly kind: "link"; readonly taskId: string; readonly threadId: string }

export interface TaskParseFailure {
  readonly ok: false
  readonly error: string
  readonly field?: string
}

export type TaskParseResult<T> = { readonly ok: true; readonly value: T } | TaskParseFailure

export const TASKS_BACKEND_REFUSALS = [
  "malformed_request",
  "unknown_client",
  "unknown_task",
  "not_allowed",
  "stale_revision",
  "invalid_transition",
  "tasks_failed",
] as const

export type TasksRefusalCode =
  | (typeof TASKS_BACKEND_REFUSALS)[number]
  | "backend_unreachable"
  | "no_backend"

export type TasksOutcome =
  | { readonly ok: true; readonly tasks: readonly Task[] }
  | {
      readonly ok: false
      readonly refusal: { readonly code: TasksRefusalCode; readonly message: string }
    }

export interface TasksBridge {
  listTasks(): Promise<TasksOutcome>
  changeTask(command: TaskCommand): Promise<TasksOutcome>
}

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value)
}

function isRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1
}

function accept<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value }
}

function refuse(error: string, field?: string): TaskParseFailure {
  return { ok: false, error, ...(field === undefined ? {} : { field }) }
}

export function isTaskDone({ history }: Pick<Task, "history">): boolean {
  return history.at(-1)?.kind === "completed"
}

export function taskStatus(task: Pick<Task, "history" | "started">): TaskStatus {
  if (isTaskDone(task)) return "done"
  return task.started === true ? "doing" : "todo"
}

export function taskPriority({ priority }: Pick<Task, "priority">): TaskPriority {
  return priority ?? "medium"
}

function isDueDate(value: unknown): value is string {
  return typeof value === "string" && isCalendarDate(value)
}

function isPriority(value: unknown): value is TaskPriority {
  return TASK_PRIORITIES.some((candidate) => candidate === value)
}

function parseStatus(status: unknown): TaskParseResult<{ readonly status?: TaskStatus }> {
  if (status === undefined) return accept({})
  const known = TASK_STATUSES.find((candidate) => candidate === status)
  return known === undefined
    ? refuse("El estado debe ser todo, doing o done.", "status")
    : accept({ status: known })
}

function parsePlanning({
  dueDate,
  priority,
}: Record<string, unknown>): TaskParseResult<Pick<TaskContent, "dueDate" | "priority">> {
  if (dueDate !== undefined && !isDueDate(dueDate)) {
    return refuse("La fecha debe ser un día real con el formato AAAA-MM-DD.", "dueDate")
  }
  if (priority !== undefined && !isPriority(priority)) {
    return refuse("La prioridad debe ser high, medium o low.", "priority")
  }
  return accept({
    ...(dueDate === undefined ? {} : { dueDate }),
    ...(priority === undefined ? {} : { priority }),
  })
}

export function parseTaskContent(input: unknown): TaskParseResult<TaskContent> {
  if (!isRecord(input)) return refuse("La tarea no es válida.")
  const { clientId, notes = "" } = input
  const title = typeof input.title === "string" ? input.title.replace(/\s+/g, " ").trim() : ""
  if (title === "") return refuse("El título es obligatorio.", "title")
  if (title.length > TASK_LIMITS.titleLength) {
    return refuse(`El título debe tener ${TASK_LIMITS.titleLength} caracteres o menos.`, "title")
  }
  if (typeof notes !== "string" || notes.length > TASK_LIMITS.notesLength) {
    return refuse(`Las notas deben tener ${TASK_LIMITS.notesLength} caracteres o menos.`, "notes")
  }
  if (clientId !== undefined && !isClientId(clientId)) {
    return refuse("El identificador del cliente no es válido.", "clientId")
  }
  const planning = parsePlanning(input)
  if (!planning.ok) return planning
  return accept({
    title,
    notes: notes.trim(),
    ...(clientId === undefined ? {} : { clientId }),
    ...planning.value,
  })
}

export function parseTaskCommand(input: unknown): TaskParseResult<TaskCommand> {
  if (!isRecord(input)) return refuse("El cambio de la tarea no es válido.")
  const { kind, taskId, revision, threadId } = input
  if (kind === "create") {
    const content = parseTaskContent(input)
    if (!content.ok) return content
    const status = parseStatus(input.status)
    return status.ok ? accept({ kind, ...content.value, ...status.value }) : status
  }
  if (!isId(taskId)) return refuse("El identificador de la tarea no es válido.", "taskId")
  if (kind === "link") {
    return isSessionThreadId(threadId)
      ? accept({ kind, taskId, threadId })
      : refuse("La conversación de la tarea no es válida.", "threadId")
  }
  if (!isRevision(revision)) return refuse("La versión de la tarea no es válida.", "revision")
  switch (kind) {
    case "edit": {
      const content = parseTaskContent(input)
      if (!content.ok) return content
      const status = parseStatus(input.status)
      return status.ok
        ? accept({ kind, taskId, revision, ...content.value, ...status.value })
        : status
    }
    case "plan": {
      const { dueDate, priority } = input
      const planning = parsePlanning({ priority, dueDate: dueDate ?? undefined })
      if (!planning.ok) return planning
      const status = parseStatus(input.status)
      if (!status.ok) return status
      const changes = {
        ...planning.value,
        ...status.value,
        ...(dueDate === null ? { dueDate } : {}),
      }
      return Object.keys(changes).length === 0
        ? refuse("Falta qué cambiar: estado, prioridad o fecha.")
        : accept({ kind, taskId, revision, ...changes })
    }
    case "complete":
    case "reopen":
      return accept({ kind, taskId, revision })
    default:
      return refuse("El cambio de la tarea no es válido.")
  }
}

function parseHistory(input: unknown): TaskParseResult<readonly TaskEvent[]> {
  const invalid = refuse("El historial de una tarea no es válido.")
  if (!Array.isArray(input) || input.length === 0) return invalid
  const history: TaskEvent[] = []
  for (const entry of input) {
    if (!isRecord(entry)) return invalid
    const { by, at, threadId, runId } = entry
    const kind = TASK_EVENT_KINDS.find((candidate) => candidate === entry.kind)
    const previous = history.at(-1)?.kind
    const follows =
      kind === "created"
        ? previous === undefined
        : kind === "completed"
          ? previous === "created" || previous === "reopened"
          : previous === "completed"
    if (kind === undefined || !follows) return invalid
    if (by !== "agent" && by !== "person") return invalid
    if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return invalid
    if (threadId !== undefined && !isSessionThreadId(threadId)) return invalid
    if (runId !== undefined && !isId(runId)) return invalid
    history.push({
      kind,
      by,
      at,
      ...(threadId === undefined ? {} : { threadId }),
      ...(runId === undefined ? {} : { runId }),
    })
  }
  return accept(history)
}

function parseTask(input: unknown): TaskParseResult<Task> {
  if (!isRecord(input)) return refuse("La tarea no es válida.")
  const { id, revision, threadId } = input
  if (!isId(id) || !isRevision(revision)) return refuse("La tarea no es válida.")
  if (threadId !== undefined && !isSessionThreadId(threadId)) {
    return refuse("La conversación de una tarea no es válida.")
  }
  const { dueDate, priority } = input
  const content = parseTaskContent({
    ...input,
    dueDate: isDueDate(dueDate) ? dueDate : undefined,
    priority: isPriority(priority) ? priority : undefined,
  })
  if (!content.ok) return content
  const history = parseHistory(input.history)
  if (!history.ok) return history
  const started = input.started === true && !isTaskDone({ history: history.value })
  return accept({
    ...content.value,
    id,
    revision,
    ...(threadId === undefined ? {} : { threadId }),
    ...(started ? { started } : {}),
    history: history.value,
  })
}

export function parseTasks(input: unknown): TaskParseResult<readonly Task[]> {
  if (!Array.isArray(input)) return refuse("La lista de tareas no es válida.")
  const tasks = new Map<string, Task>()
  for (const entry of input) {
    const parsed = parseTask(entry)
    if (!parsed.ok) return parsed
    if (tasks.has(parsed.value.id)) return refuse("Hay dos tareas con el mismo identificador.")
    tasks.set(parsed.value.id, parsed.value)
  }
  return accept([...tasks.values()])
}
