import type { JSX } from "react"

import { cn } from "@/lib/utils"

const DAY_MS = 86_400_000
const TIME = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" })
const DAY = new Intl.DateTimeFormat("es", { day: "numeric", month: "numeric" })
const DAY_WITH_YEAR = new Intl.DateTimeFormat("es", {
  day: "numeric",
  month: "numeric",
  year: "numeric",
})
const LONG_DAY = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric" })

function dayIndex(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

export function messageTimeLabel(at: string, now: Date = new Date()): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ""
  const time = TIME.format(date)
  const days = dayIndex(now) - dayIndex(date)
  if (days <= 0) return time
  if (days === 1) return `ayer a las ${time}`
  const day = date.getFullYear() === now.getFullYear() ? DAY : DAY_WITH_YEAR
  return `${day.format(date)} ${time}`
}

export function MessageTime({
  at,
  className,
}: {
  readonly at: string | null | undefined
  readonly className?: string
}): JSX.Element | null {
  const label = at === null || at === undefined ? "" : messageTimeLabel(at)
  if (at === null || at === undefined || label === "") return null
  const date = new Date(at)
  return (
    <time
      dateTime={at}
      title={`${TIME.format(date)}, ${LONG_DAY.format(date)}`}
      data-slot-name="message-time"
      className={cn("text-xs text-(--ink-200) tabular-nums", className)}
    >
      {label}
    </time>
  )
}
