import {
  applyItemDelta,
  type ContextUsage,
  isTerminalRunStatus,
  type ProviderEvent,
  type ProviderFailure,
  type ProviderId,
  type ProviderStatus,
  type RequestResolution,
  type RunStatus,
  type TurnItem,
  type UsageLimitWindow,
} from "@aivora/contracts"

export interface ProviderRunState {
  readonly id: string
  readonly status: RunStatus
  readonly startedAt: string | null
  readonly endedAt: string | null
  readonly providerId?: ProviderId
  readonly instanceId?: string
  readonly failure?: ProviderFailure
}

export interface ProviderState {
  readonly items: readonly TurnItem[]
  readonly runs: Readonly<Record<string, ProviderRunState>>
  readonly runOrder: readonly string[]
  readonly lastSeq: number
  readonly requests: Readonly<Record<string, RequestResolution>>
  readonly usage: ContextUsage | null
  readonly limits: readonly UsageLimitWindow[]
  readonly provider: ProviderStatus | null
}

export const EMPTY_PROVIDER_STATE: ProviderState = {
  items: [],
  runs: {},
  runOrder: [],
  lastSeq: -1,
  requests: {},
  usage: null,
  limits: [],
  provider: null,
}

function upsertItem(items: readonly TurnItem[], item: TurnItem): readonly TurnItem[] {
  const rest = items.filter((existing) => existing.id !== item.id)
  const index = rest.findIndex((existing) => existing.ordinal > item.ordinal)
  if (index === -1) return [...rest, item]
  return [...rest.slice(0, index), item, ...rest.slice(index)]
}

function earliestItemStart(items: readonly TurnItem[], runId: string): string | null {
  let earliest: string | null = null
  for (const item of items) {
    if (item.runId !== runId || item.startedAt === null) continue
    if (earliest === null || item.startedAt < earliest) earliest = item.startedAt
  }
  return earliest
}

export function applyProviderEvent(state: ProviderState, event: ProviderEvent): ProviderState {
  if (event.seq <= state.lastSeq) return state
  const next = { ...state, lastSeq: event.seq }
  switch (event.type) {
    case "item.upserted":
      return { ...next, items: upsertItem(state.items, event.item) }
    case "item.delta":
      return { ...next, items: applyItemDelta(state.items, event) }
    case "run.updated": {
      const { run } = event
      const previous = state.runs[run.id]
      const terminal = isTerminalRunStatus(run.status)
      const startedAt =
        previous?.startedAt ?? (terminal ? earliestItemStart(state.items, run.id) : run.updatedAt)
      const providerId = run.providerId ?? previous?.providerId
      const instanceId = run.instanceId ?? previous?.instanceId
      const updated: ProviderRunState = {
        id: run.id,
        status: run.status,
        startedAt,
        endedAt: terminal ? run.updatedAt : null,
        ...(providerId === undefined ? {} : { providerId }),
        ...(instanceId === undefined ? {} : { instanceId }),
        ...(run.failure === undefined ? {} : { failure: run.failure }),
      }
      return {
        ...next,
        runs: { ...state.runs, [run.id]: updated },
        runOrder: previous === undefined ? [...state.runOrder, run.id] : state.runOrder,
      }
    }
    case "request.resolved":
      return { ...next, requests: { ...state.requests, [event.requestId]: event.resolution } }
    case "usage.updated":
      return { ...next, usage: event.usage }
    case "limits.updated":
      return { ...next, limits: event.limits }
    case "provider.status":
      return { ...next, provider: event.provider }
  }
}

export function reduceProviderEvents(
  events: readonly ProviderEvent[],
  initial: ProviderState = EMPTY_PROVIDER_STATE,
): ProviderState {
  return events.reduce(applyProviderEvent, initial)
}

export function replaceWithSnapshot(_state: ProviderState, snapshot: ProviderState): ProviderState {
  return snapshot
}

export function runDurationMs(run: ProviderRunState): number | null {
  if (run.startedAt === null || run.endedAt === null) return null
  const ms = Date.parse(run.endedAt) - Date.parse(run.startedAt)
  return Number.isFinite(ms) && ms >= 0 ? ms : null
}

export function formatDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const parts: string[] = []
  if (hours > 0) parts.push(`${hours} h`)
  if (minutes > 0) parts.push(`${minutes} m`)
  if (seconds > 0) parts.push(`${seconds} s`)
  return parts.join(" ")
}
