import { type CalendarEvent, WEEKDAYS, weekStart } from "../calendar-model"
import { dateKey } from "../today"

export const WEEKDAY_HEADERS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"] as const

const MONTHS_LONG = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const

export const MONTH_CHIP_LIMIT = 2

export const DAY_HOURS: readonly string[] = Array.from(
  { length: 13 },
  (_, index) => `${String(8 + index).padStart(2, "0")}:00`,
)

export function dayHours(events: readonly CalendarEvent[]): readonly string[] {
  const hours = events.map((event) => `${event.time.slice(0, 2)}:00`)
  return [...new Set([...DAY_HOURS, ...hours])].sort()
}

export function isWeekend(date: Date): boolean {
  return date.getDay() === 0 || date.getDay() === 6
}

export function eventsOn(date: Date, events: readonly CalendarEvent[]): readonly CalendarEvent[] {
  const key = dateKey(date)
  return events.filter((event) => event.date === key)
}

export interface MonthCell {
  readonly key: string
  readonly date: Date | null
}

export function monthCells(anchor: Date): readonly MonthCell[] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const lead = (first.getDay() + 6) % 7
  const days = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate()
  const cells: MonthCell[] = Array.from({ length: lead }, (_, index) => ({
    key: `lead-${index}`,
    date: null,
  }))
  for (let date = 1; date <= days; date += 1) {
    cells.push({
      key: `day-${date}`,
      date: new Date(anchor.getFullYear(), anchor.getMonth(), date),
    })
  }
  for (let index = 0; cells.length % 7 !== 0; index += 1) {
    cells.push({ key: `trail-${index}`, date: null })
  }
  return cells
}

export function weekDays(anchor: Date): readonly Date[] {
  const start = weekStart(anchor)
  return Array.from(
    { length: 7 },
    (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index),
  )
}

export function splitChips(events: readonly CalendarEvent[]): {
  readonly shown: readonly CalendarEvent[]
  readonly more: number
} {
  return {
    shown: events.slice(0, MONTH_CHIP_LIMIT),
    more: Math.max(0, events.length - MONTH_CHIP_LIMIT),
  }
}

export function moreLabel(count: number): string {
  return `+${count} más`
}

export function dayModalTitle(date: Date, count: number): string {
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS_LONG[date.getMonth()]} · ${count} publicaciones`
}

export function eventsAtHour(
  hour: string,
  events: readonly CalendarEvent[],
): readonly CalendarEvent[] {
  const prefix = hour.slice(0, 2)
  return events.filter((event) => event.time.slice(0, 2) === prefix)
}
