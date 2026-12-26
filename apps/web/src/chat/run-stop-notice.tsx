import { isTerminalRunStatus, type RunInterruptRequestItem } from "@aivora/contracts"
import type { JSX } from "react"
import { useEffect, useState } from "react"

import { formatDuration, type ProviderState } from "./provider-state"

export interface StopNotice {
  readonly runId: string
  readonly requestedAt: string
  readonly unresponsive: boolean
}

export function stopNoticeOf(state: ProviderState): StopNotice | null {
  let request: RunInterruptRequestItem | null = null
  for (const item of state.items) {
    if (item.type === "run_interrupt_request") request = item
  }
  if (request === null) return null
  const runId = request.runId
  if (state.items.some((item) => item.type === "run_interrupt_result" && item.runId === runId)) {
    return null
  }
  const run = state.runs[runId]
  if (run !== undefined && isTerminalRunStatus(run.status)) return null
  return {
    runId,
    requestedAt: request.startedAt ?? request.updatedAt,
    unresponsive: request.unresponsiveAt !== undefined,
  }
}

export const STOP_NOTICE_COPY = {
  stopping: "Deteniendo",
  title: "El agente no responde a Detener",
  description: "Puede estar corto de memoria. Forzar detención termina sus procesos.",
  force: "Forzar detención",
  forcing: "Forzando detención…",
} as const

export function elapsedSince(requestedAt: string, now: number): string {
  const started = Date.parse(requestedAt)
  return formatDuration(Number.isFinite(started) ? Math.max(0, now - started) : 0)
}

export interface RunStopNoticeViewProps {
  readonly notice: StopNotice
  readonly now: number
  readonly forcing: boolean
  readonly onForceStop: () => void
}

export function RunStopNoticeView({
  notice,
  now,
  forcing,
  onForceStop,
}: RunStopNoticeViewProps): JSX.Element {
  const elapsed = elapsedSince(notice.requestedAt, now)
  return (
    <div
      role="status"
      data-slot-name="run-stop-notice"
      className="mb-2 flex items-center gap-3 rounded-xl border border-line-3 bg-surface-card px-4 py-3 text-sm"
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium text-(--ink-100)">
          {notice.unresponsive ? STOP_NOTICE_COPY.title : STOP_NOTICE_COPY.stopping}
          <span className="ml-2 font-normal text-(--ink-250) tabular-nums">{elapsed}</span>
        </p>
        {notice.unresponsive ? (
          <p className="text-xs text-(--ink-250)">{STOP_NOTICE_COPY.description}</p>
        ) : null}
      </div>
      {notice.unresponsive ? (
        <button
          type="button"
          disabled={forcing}
          onClick={onForceStop}
          className="shrink-0 rounded-lg min-h-8 bg-destructive px-3 text-xs font-medium text-(--ink-950) disabled:opacity-60"
        >
          {forcing ? STOP_NOTICE_COPY.forcing : STOP_NOTICE_COPY.force}
        </button>
      ) : null}
    </div>
  )
}

export interface RunStopNoticeProps {
  readonly state: ProviderState
  readonly forcing: boolean
  readonly onForceStop: () => void
}

export function RunStopNotice({
  state,
  forcing,
  onForceStop,
}: RunStopNoticeProps): JSX.Element | null {
  const notice = stopNoticeOf(state)
  const [now, setNow] = useState(() => Date.now())
  const active = notice !== null
  useEffect(() => {
    if (!active) return
    const handle = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(handle)
  }, [active])
  if (notice === null) return null
  return <RunStopNoticeView notice={notice} now={now} forcing={forcing} onForceStop={onForceStop} />
}
