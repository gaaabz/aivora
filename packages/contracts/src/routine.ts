import type { ModelSelection, ProviderId, RuntimeMode } from "./agent-provider.ts"
import { isClientId } from "./client.ts"
import { isProviderInstanceId } from "./provider-settings.ts"
import { isSessionThreadId } from "./session-thread.ts"

export const ROUTINES_PATH = "/routines"

export const ROUTINE_LIMITS = { count: 50, promptLength: 10_000 } as const

export const ROUTINE_RESULTS = ["started", "tried", "failed", "missed", "busy"] as const

export type RoutineResult = (typeof ROUTINE_RESULTS)[number]

export interface RoutineOutcome {
  readonly at: number
  readonly result: RoutineResult
  readonly message?: string
}

export interface RoutineContent {
  readonly clientId: string
  readonly prompt: string
  readonly days: readonly number[]
  readonly time: string
  readonly selection: ModelSelection
  readonly runtimeMode: RuntimeMode
}

export interface Routine extends RoutineContent {
  readonly id: string
  readonly enabled: boolean
  readonly handledUntil: number
  readonly threadId?: string
  readonly last?: RoutineOutcome
}

export type RoutineCommand =
  | ({ readonly kind: "create" } & RoutineContent)
  | ({ readonly kind: "edit"; readonly id: string } & RoutineContent)
  | { readonly kind: "enable"; readonly id: string; readonly enabled: boolean }
  | { readonly kind: "try"; readonly id: string }
  | { readonly kind: "delete"; readonly id: string }

const PROVIDERS: readonly ProviderId[] = ["claude", "codex", "acp"]
const MODES: readonly RuntimeMode[] = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value)
}

function parseSelection(value: unknown): ModelSelection | undefined {
  if (!isRecord(value)) return undefined
  const { provider, instanceId, model, options } = value
  const known = PROVIDERS.find((candidate) => candidate === provider)
  if (known === undefined || typeof model !== "string" || model.trim() === "") return undefined
  if (instanceId !== undefined && !isProviderInstanceId(instanceId)) return undefined
  if (!Array.isArray(options)) return undefined
  const chosen: ModelSelection["options"][number][] = []
  for (const option of options as readonly unknown[]) {
    if (!isRecord(option) || typeof option.id !== "string") return undefined
    if (typeof option.value !== "string" && typeof option.value !== "boolean") return undefined
    chosen.push({ id: option.id, value: option.value })
  }
  return {
    provider: known,
    ...(instanceId === undefined ? {} : { instanceId }),
    model,
    options: chosen,
  }
}

function parseContent(value: Record<string, unknown>): RoutineContent | undefined {
  const { clientId, prompt, days, time } = value
  const selection = parseSelection(value.selection)
  const runtimeMode = MODES.find((candidate) => candidate === value.runtimeMode)
  if (!isClientId(clientId) || selection === undefined || runtimeMode === undefined)
    return undefined
  if (typeof prompt !== "string" || prompt.trim() === "") return undefined
  if (prompt.length > ROUTINE_LIMITS.promptLength) return undefined
  if (typeof time !== "string" || !TIME_PATTERN.test(time)) return undefined
  if (!Array.isArray(days) || days.length === 0) return undefined
  const chosen = [0, 1, 2, 3, 4, 5, 6].filter((day) => days.includes(day))
  if (chosen.length !== days.length) return undefined
  return { clientId, prompt, days: chosen, time, selection, runtimeMode }
}

export function parseRoutineCommand(value: unknown): RoutineCommand | undefined {
  if (!isRecord(value)) return undefined
  const { kind, id, enabled } = value
  if (kind === "create" || kind === "edit") {
    const content = parseContent(value)
    if (content === undefined) return undefined
    if (kind === "create") return { kind, ...content }
    return isId(id) ? { kind, id, ...content } : undefined
  }
  if (!isId(id)) return undefined
  if (kind === "enable") return typeof enabled === "boolean" ? { kind, id, enabled } : undefined
  return kind === "try" || kind === "delete" ? { kind, id } : undefined
}

function parseOutcome(value: unknown): RoutineOutcome | undefined {
  if (!isRecord(value)) return undefined
  const { at, message } = value
  const result = ROUTINE_RESULTS.find((candidate) => candidate === value.result)
  if (typeof at !== "number" || !Number.isFinite(at) || result === undefined) return undefined
  if (message !== undefined && typeof message !== "string") return undefined
  return { at, result, ...(message === undefined ? {} : { message }) }
}

export function parseRoutines(value: unknown): readonly Routine[] | undefined {
  if (!Array.isArray(value)) return undefined
  const routines: Routine[] = []
  for (const item of value as readonly unknown[]) {
    if (!isRecord(item)) return undefined
    const { id, enabled, handledUntil, threadId } = item
    const content = parseContent(item)
    const last = parseOutcome(item.last)
    if (content === undefined || !isId(id) || typeof enabled !== "boolean") return undefined
    if (typeof handledUntil !== "number" || !Number.isFinite(handledUntil)) return undefined
    if (threadId !== undefined && !isSessionThreadId(threadId)) return undefined
    if (item.last !== undefined && last === undefined) return undefined
    if (routines.some((routine) => routine.id === id)) return undefined
    routines.push({
      id,
      ...content,
      enabled,
      handledUntil,
      ...(threadId === undefined ? {} : { threadId }),
      ...(last === undefined ? {} : { last }),
    })
  }
  return routines
}

export function lastSlot(
  { days, time }: Pick<Routine, "days" | "time">,
  now: number,
): number | undefined {
  const [hours = 0, minutes = 0] = time.split(":").map(Number)
  const today = new Date(now)
  for (let back = 0; back <= 7; back += 1) {
    const slot = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - back,
      hours,
      minutes,
    )
    if (slot.getTime() <= now && days.includes(slot.getDay())) return slot.getTime()
  }
  return undefined
}
