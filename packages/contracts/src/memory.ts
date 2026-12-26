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
  readonly engram?: { readonly version?: string; readonly usable: boolean }
  readonly latest?: string
  readonly checkedAt?: string
  readonly error?: string
  readonly obsidianFolder?: string
  readonly obsidianError?: string
}

export const MEMORY_ACTIONS = ["install", "decline", "check", "repair", "update"] as const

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
}

export interface MemoryEntriesRequest {
  readonly clientId?: string
  readonly query?: string
  readonly forget?: MemoryEntryRef | "all"
}

export type MemoryEntriesOutcome =
  | {
      readonly ok: true
      readonly entries: readonly MemoryEntry[]
      readonly total: number
      readonly remains?: string
    }
  | { readonly ok: false; readonly message: string }

export const MAX_MEMORY_QUERY_LENGTH = 200

export interface MemoryBridge {
  memoryStatus(): Promise<MemoryOutcome>
  changeMemory(action: MemoryAction): Promise<MemoryOutcome>
  memoryEntries(request: MemoryEntriesRequest): Promise<MemoryEntriesOutcome>
  setObsidianFolder(folder: string | null): Promise<MemoryOutcome>
}

function isMemoryEntryRef(value: unknown): value is MemoryEntryRef {
  const { kind, id } = (value ?? {}) as Partial<MemoryEntryRef>
  return (kind === "memory" || kind === "message") && Number.isSafeInteger(id) && Number(id) > 0
}

export function parseMemoryEntriesRequest(input: unknown): MemoryEntriesRequest | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { clientId, query, forget } = input as Record<string, unknown>
  if (clientId !== undefined && !isClientId(clientId)) return undefined
  if (query !== undefined) {
    if (typeof query !== "string" || query.length > MAX_MEMORY_QUERY_LENGTH) return undefined
  }
  if (forget !== undefined && forget !== "all" && !isMemoryEntryRef(forget)) return undefined
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(query === undefined ? {} : { query }),
    ...(forget === undefined
      ? {}
      : { forget: forget === "all" ? forget : { kind: forget.kind, id: forget.id } }),
  }
}

export function isMemoryAction(value: unknown): value is MemoryAction {
  return MEMORY_ACTIONS.some((action) => action === value)
}
