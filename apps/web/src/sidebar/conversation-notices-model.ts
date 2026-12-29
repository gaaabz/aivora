import type { RunStatus, SessionThreadSummary } from "@aivora/contracts"

import type { NotificationMode } from "@/settings/preferences"

export type NoticeKind = "done" | "failed" | "input"

export const NOTICE_TITLES: Readonly<Record<NoticeKind, string>> = {
  done: "El agente terminó",
  failed: "El agente falló",
  input: "El agente necesita tu respuesta",
}

export type SeenStatuses = ReadonlyMap<string, RunStatus>

export interface Notice {
  readonly threadId: string
  readonly title: string
  readonly kind: NoticeKind
}

const KINDS: Partial<Record<RunStatus, NoticeKind>> = {
  completed: "done",
  failed: "failed",
  waiting: "input",
}
const ENDED: readonly RunStatus[] = ["completed", "failed", "interrupted", "cancelled"]

export function statusesOf(
  threads: readonly Pick<SessionThreadSummary, "id" | "status">[],
): SeenStatuses {
  return new Map(threads.map(({ id, status }) => [id, status]))
}

export function noticesOf(
  seen: SeenStatuses,
  threads: readonly Pick<SessionThreadSummary, "id" | "status" | "title">[],
): readonly Notice[] {
  return threads.flatMap(({ id, status, title }) => {
    const before = seen.get(id)
    const kind = KINDS[status]
    if (before === undefined || before === status || kind === undefined) return []
    if (kind !== "input" && ENDED.includes(before)) return []
    return [{ threadId: id, title, kind }]
  })
}

export interface NoticeChannels {
  readonly sound: boolean
  readonly system: boolean
  readonly inApp: boolean
}

export function channelsFor(
  { focused, onScreen }: { readonly focused: boolean; readonly onScreen: boolean },
  mode: NotificationMode,
  inAppNotices: boolean,
): NoticeChannels {
  if (focused && onScreen) return { sound: false, system: false, inApp: false }
  return {
    sound: mode === "both" || mode === "sound",
    system: !focused && (mode === "both" || mode === "system"),
    inApp: focused && inAppNotices,
  }
}
