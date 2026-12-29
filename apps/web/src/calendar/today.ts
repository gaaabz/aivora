import type { PieceSchedule } from "@aivora/contracts"
import { format } from "date-fns"
import { useEffect, useState } from "react"

const RECHECK_MS = 60_000

export function dateKey(date: Date): string {
  return format(date, "yyyy-MM-dd")
}

export function dateFromKey(key: string): Date {
  const [year = 0, month = 1, day = 1] = key.split("-").map(Number)
  return new Date(year, month - 1, day)
}

export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function todayIn(timeZone: PieceSchedule["timeZone"], now: number = Date.now()): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now)
}

export function watchToday(onDay: (now: Date) => void): () => void {
  let timer: ReturnType<typeof setTimeout>
  const tick = (): void => {
    const now = new Date()
    onDay(now)
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    timer = setTimeout(tick, Math.min(midnight.getTime() - now.getTime(), RECHECK_MS))
  }
  tick()
  return () => clearTimeout(timer)
}

export function useToday(): Date {
  const [today, setToday] = useState(() => new Date())
  useEffect(
    () => watchToday((now) => setToday((shown) => (dateKey(shown) === dateKey(now) ? shown : now))),
    [],
  )
  return today
}
