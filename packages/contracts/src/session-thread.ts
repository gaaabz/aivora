import type { ProviderId, RunStatus } from "./agent-provider.ts"

export const MAIN_THREAD_ID = "main"
export const EMPTY_THREAD_ID = "new"

const THREAD_ID_PATTERN = /^(?:main|new(?:-\d{1,16})?)$/

export interface SessionThreadSummary {
  readonly id: string
  readonly title: string
  readonly status: RunStatus
  readonly providerId: ProviderId
  readonly instanceId: string
  readonly updatedAt: string | null
  readonly usedProviderIds?: readonly ProviderId[]
  readonly backgroundWork?: boolean
  readonly clientId?: string
  readonly archivedAt?: string
}

export function isSessionThreadId(value: unknown): value is string {
  return typeof value === "string" && THREAD_ID_PATTERN.test(value)
}
