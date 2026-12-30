import type { UsageLimitWindow } from "@aivora/contracts"
import type { JSX } from "react"

import { cn } from "@/lib/utils"

import { formatResetTime } from "./error-banner"

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  "5-hour": "5 horas",
  "7-day": "7 días",
  "7-day with overage": "7 días con exceso",
  "7-day Opus": "7 días Opus",
  "7-day Sonnet": "7 días Sonnet",
  Overage: "exceso",
}

export function limitWindowLabel(label: string): string {
  return WINDOW_LABELS[label] ?? label
}

export interface LimitLine {
  readonly label: string
  readonly percent: string | null
  readonly reset: string | null
  readonly exhausted: boolean
}

export function limitLine(window: UsageLimitWindow): LimitLine {
  return {
    label: limitWindowLabel(window.label),
    percent: window.usedPercent === undefined ? null : `${Math.round(window.usedPercent)} %`,
    reset:
      window.resetsAt === undefined ? null : `se restablece ${formatResetTime(window.resetsAt)}`,
    exhausted:
      window.status === "rejected" ||
      (window.usedPercent !== undefined && window.usedPercent >= 100),
  }
}

export function UsageLimits({
  limits,
}: {
  readonly limits: readonly UsageLimitWindow[]
}): JSX.Element | null {
  if (limits.length === 0) return null
  return (
    <ul data-slot-name="usage-limits" className="flex flex-col gap-1 text-xs">
      {limits.map((window) => {
        const line = limitLine(window)
        return (
          <li
            key={window.label}
            data-exhausted={line.exhausted || undefined}
            className={cn("flex gap-2", line.exhausted ? "text-destructive" : "")}
          >
            <span className="font-medium">{line.label}</span>
            {line.percent === null ? null : <span className="tabular-nums">{line.percent}</span>}
            {line.reset === null ? null : <span>{line.reset}</span>}
          </li>
        )
      })}
    </ul>
  )
}
