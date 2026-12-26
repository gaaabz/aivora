import {
  type Client,
  type SessionThreadSummary,
  type Task,
  type TaskEvent,
  type TaskEventKind,
  type TaskPriority,
  type TaskStatus,
  taskPriority,
  taskStatus,
} from "@aivora/contracts"
import { addDays, format } from "date-fns"
import { es } from "date-fns/locale"

import { dateFromKey, dateKey } from "@/calendario/today"
import { matchClient } from "@/clients/client-choice"

const EVENT_NAMES: Readonly<Record<TaskEventKind, string>> = {
  created: "Creada",
  completed: "Completada",
  reopened: "Reabierta",
}

const MOMENT_FORMAT = new Intl.DateTimeFormat("es", { dateStyle: "medium", timeStyle: "short" })

export const PRIORITY_LOOK: Readonly<
  Record<TaskPriority, { readonly label: string; readonly color: string }>
> = {
  high: { label: "Alta", color: "#F87171" },
  medium: { label: "Media", color: "#FBBF24" },
  low: { label: "Baja", color: "#71717A" },
}

export const STATUS_LOOK: Readonly<
  Record<TaskStatus, { readonly label: string; readonly color: string; readonly next: TaskStatus }>
> = {
  todo: { label: "Por hacer", color: "#A1A1AA", next: "doing" },
  doing: { label: "En curso", color: "#60A5FA", next: "done" },
  done: { label: "Hecha", color: "#3FB27F", next: "todo" },
}

export const TASK_GROUPS = [
  { id: "late", label: "Atrasadas", color: "#F87171" },
  { id: "today", label: "Hoy", color: "var(--brand)" },
  { id: "next", label: "Próximas", color: "var(--ink-200)" },
  { id: "done", label: "Hechas", color: "var(--ink-250)" },
] as const

export type TaskGroup = (typeof TASK_GROUPS)[number]["id"]

export const TASK_FILTERS = [
  { id: "open", label: "Abiertas" },
  { id: "today", label: "Hoy" },
  { id: "late", label: "Atrasadas" },
  { id: "done", label: "Hechas" },
  { id: "all", label: "Todas" },
] as const

export type TaskFilter = (typeof TASK_FILTERS)[number]["id"]

export type TasksLayout = "board" | "list"

const LAYOUT_KEY = "aivora.tasks-layout"

export function readTasksLayout(storage: Storage | undefined): TasksLayout {
  try {
    return storage?.getItem(LAYOUT_KEY) === "board" ? "board" : "list"
  } catch {
    return "list"
  }
}

export function saveTasksLayout(storage: Storage | undefined, layout: TasksLayout): void {
  try {
    storage?.setItem(LAYOUT_KEY, layout)
  } catch {}
}

export type Threads = readonly SessionThreadSummary[] | undefined

export type TaskConversation =
  | { readonly kind: "none" }
  | { readonly kind: "missing" }
  | { readonly kind: "open"; readonly threadId: string; readonly title: string }

export function groupOf(task: Task, today: string): TaskGroup {
  if (taskStatus(task) === "done") return "done"
  if (task.dueDate === undefined || task.dueDate > today) return "next"
  return task.dueDate === today ? "today" : "late"
}

export function passesFilter(task: Task, filter: TaskFilter, today: string): boolean {
  if (filter === "all") return true
  const group = groupOf(task, today)
  return filter === "open" ? group !== "done" : group === filter
}

export function matchesSearch(task: Task, client: Client | undefined, search: string): boolean {
  return matchClient("", search, [task.title, client?.name ?? ""]) === 1
}

const PRIORITY_ORDER: Readonly<Record<TaskPriority, number>> = { high: 0, medium: 1, low: 2 }

export function byDueDate(a: Task, b: Task): number {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === undefined) return 1
    if (b.dueDate === undefined) return -1
    return a.dueDate < b.dueDate ? -1 : 1
  }
  return PRIORITY_ORDER[taskPriority(a)] - PRIORITY_ORDER[taskPriority(b)]
}

export function dayLabel(day: string, today: string): string {
  const date = dateFromKey(day)
  const pattern = day.slice(0, 4) === today.slice(0, 4) ? "EEE d MMM" : "EEE d MMM yyyy"
  return format(date, pattern, { locale: es })
}

export function dueLabel(task: Task, today: string): string {
  const { dueDate } = task
  if (dueDate === undefined) return "Sin fecha"
  if (taskStatus(task) !== "done") {
    const now = dateFromKey(today)
    if (dueDate === today) return "Hoy"
    if (dueDate === dateKey(addDays(now, 1))) return "Mañana"
    if (dueDate === dateKey(addDays(now, -1))) return "Ayer"
  }
  return dayLabel(dueDate, today)
}

export function dueColor(task: Task, today: string): string {
  const group = groupOf(task, today)
  return TASK_GROUPS.find(({ id }) => id === group)?.color ?? "var(--ink-200)"
}

export function tasksSummary(tasks: readonly Task[], today: string): string {
  const count = (filter: TaskFilter): number =>
    tasks.filter((task) => passesFilter(task, filter, today)).length
  const open = count("open")
  const late = count("late")
  const due = count("today")
  return [
    `${String(open)} ${open === 1 ? "abierta" : "abiertas"}`,
    ...(late === 0 ? [] : [`${String(late)} ${late === 1 ? "atrasada" : "atrasadas"}`]),
    ...(due === 0 ? [] : [`${String(due)} para hoy`]),
  ].join(" · ")
}

export function isFromChat({ history }: Pick<Task, "history">): boolean {
  return history[0]?.by === "agent"
}

export function eventLabel({ kind, by }: Pick<TaskEvent, "kind" | "by">): string {
  return `${EVENT_NAMES[kind]} por ${by === "agent" ? "el agente" : "ti"}`
}

export function momentLabel(at: string): string {
  return MOMENT_FORMAT.format(new Date(at))
}

export function conversationOf(threadId: string | undefined, threads: Threads): TaskConversation {
  if (threadId === undefined) return { kind: "none" }
  if (threads === undefined) return { kind: "open", threadId, title: "la conversación" }
  const thread = threads.find((candidate) => candidate.id === threadId)
  return thread === undefined
    ? { kind: "missing" }
    : { kind: "open", threadId, title: `«${thread.title}»` }
}

export function taskPrompt({ title, notes }: Pick<Task, "title" | "notes">): string {
  const request = `Ayúdame a resolver esta tarea: ${title}`
  return notes === "" ? request : `${request}\n\n${notes}`
}

export function requestDraft(draft: string, request: string): string {
  const kept = draft.trimEnd()
  return kept === "" ? request.trim() : `${kept}\n\n${request.trim()}`
}
