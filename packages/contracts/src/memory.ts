import { isClientId } from "./client.ts"

export type MemoryTask = "start" | "install" | "repair" | "update"

export type MemoryState = "unsupported" | "absent" | "declined" | "working" | "ready" | "stopped"

export interface MemoryStatus {
  readonly state: MemoryState
  readonly checking: boolean
  readonly downloadBytes: number
  readonly task?: MemoryTask
  readonly percent?: number
  readonly version?: string
  readonly engram?: {
    readonly version?: string
    readonly usable: boolean
    readonly required?: string
  }
  readonly latest?: string
  readonly checkedAt?: string
  readonly error?: string
  readonly obsidianFolder?: string
  readonly obsidianError?: string
}

export const MEMORY_ACTIONS = ["install", "decline", "look", "check", "repair", "update"] as const

export type MemoryAction = (typeof MEMORY_ACTIONS)[number]

export type MemoryOutcome =
  | { readonly ok: true; readonly status: MemoryStatus }
  | { readonly ok: false; readonly message: string }

export type MemoryEntryKind = "memory" | "message"

export interface MemoryEntryRef {
  readonly kind: MemoryEntryKind
  readonly id: number
}

export interface MemoryEntry extends MemoryEntryRef {
  readonly title?: string
  readonly text: string
  readonly at: string
  readonly lesson?: MemoryLesson
}

export interface MemoryLesson {
  readonly revision: number
  readonly state: "pending" | "approved"
  readonly approved?: { readonly author: string; readonly at: string }
}

export interface MemoryLessonRef {
  readonly id: number
  readonly revision: number
}

export interface MemoryLessonEdit extends MemoryLessonRef {
  readonly title: string
  readonly text: string
}

const MEMORY_VIEWS = ["pending", "approved", "memories"] as const

export interface MemoryEntriesRequest {
  readonly clientId?: string
  readonly view?: (typeof MEMORY_VIEWS)[number]
  readonly query?: string
  readonly forget?: MemoryEntryRef | "all"
  readonly approve?: MemoryLessonRef
  readonly edit?: MemoryLessonEdit
}

export type MemoryEntriesOutcome =
  | {
      readonly ok: true
      readonly entries: readonly MemoryEntry[]
      readonly total: number
      readonly counts: Readonly<Record<(typeof MEMORY_VIEWS)[number], number>>
      readonly remains?: string
      readonly refusal?: string
    }
  | { readonly ok: false; readonly message: string }

export const MAX_MEMORY_QUERY_LENGTH = 200

export const MEMORY_LESSON_LIMITS = { titleLength: 160, textLength: 4_000 } as const

export interface MemoryBridge {
  memoryStatus(): Promise<MemoryOutcome>
  changeMemory(action: MemoryAction): Promise<MemoryOutcome>
  memoryEntries(request: MemoryEntriesRequest): Promise<MemoryEntriesOutcome>
  setObsidianFolder(folder: string | null): Promise<MemoryOutcome>
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function isMemoryEntryRef(value: unknown): value is MemoryEntryRef {
  const { kind, id } = (value ?? {}) as Partial<MemoryEntryRef>
  return (kind === "memory" || kind === "message") && isPositiveInteger(id)
}

function lessonRefOf(value: unknown): MemoryLessonRef | undefined {
  const { id, revision } = (value ?? {}) as Partial<MemoryLessonRef>
  return isPositiveInteger(id) && isPositiveInteger(revision) ? { id, revision } : undefined
}

function lessonEditOf(value: unknown): MemoryLessonEdit | undefined {
  const ref = lessonRefOf(value)
  const { title, text } = (value ?? {}) as Partial<MemoryLessonEdit>
  if (ref === undefined || typeof title !== "string" || typeof text !== "string") return undefined
  const edit = { ...ref, title: title.trim(), text: text.trim() }
  return edit.title !== "" &&
    edit.text !== "" &&
    edit.title.length <= MEMORY_LESSON_LIMITS.titleLength &&
    edit.text.length <= MEMORY_LESSON_LIMITS.textLength
    ? edit
    : undefined
}

export function parseMemoryEntriesRequest(input: unknown): MemoryEntriesRequest | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { clientId, view, query, forget, approve, edit } = input as Record<string, unknown>
  if (clientId !== undefined && !isClientId(clientId)) return undefined
  const shown = MEMORY_VIEWS.find((known) => known === view)
  if (view !== undefined && shown === undefined) return undefined
  if (query !== undefined) {
    if (typeof query !== "string" || query.length > MAX_MEMORY_QUERY_LENGTH) return undefined
  }
  if (forget !== undefined && forget !== "all" && !isMemoryEntryRef(forget)) return undefined
  const approved = lessonRefOf(approve)
  const edited = lessonEditOf(edit)
  if (approve !== undefined && approved === undefined) return undefined
  if (edit !== undefined && edited === undefined) return undefined
  if ([forget, approve, edit].filter((change) => change !== undefined).length > 1) return undefined
  if (clientId === undefined && (approved ?? edited) !== undefined) return undefined
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(shown === undefined ? {} : { view: shown }),
    ...(query === undefined ? {} : { query }),
    ...(forget === undefined
      ? {}
      : { forget: forget === "all" ? forget : { kind: forget.kind, id: forget.id } }),
    ...(approved === undefined ? {} : { approve: approved }),
    ...(edited === undefined ? {} : { edit: edited }),
  }
}

export function isMemoryAction(value: unknown): value is MemoryAction {
  return MEMORY_ACTIONS.some((action) => action === value)
}
