import { type CalendarEvent, type CalendarView, weekStart } from "./calendar-model"
import { dateKey } from "./today"

function periodRange(view: CalendarView, anchor: Date): readonly [Date, Date] {
  if (view === "dia") {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate())
    return [start, start]
  }
  if (view === "semana") {
    const start = weekStart(anchor)
    return [start, new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)]
  }
  return [
    new Date(anchor.getFullYear(), anchor.getMonth(), 1),
    new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0),
  ]
}

export function eventsInPeriod(
  view: CalendarView,
  anchor: Date,
  events: readonly CalendarEvent[],
): readonly CalendarEvent[] {
  if (view === "tablero") return events
  const [start, end] = periodRange(view, anchor).map(dateKey) as [string, string]
  return events.filter(({ date }) => date !== undefined && date >= start && date <= end)
}

export function draftsInPeriod(
  view: CalendarView,
  anchor: Date,
  events: readonly CalendarEvent[],
): readonly CalendarEvent[] {
  return eventsInPeriod(view, anchor, events).filter(({ status }) => status === "draft")
}

export function draftsLabel(count: number): string {
  return `Aprobar ${count}${count === 1 ? " borrador" : " borradores"}`
}

export function leftOutLabel(count: number): string {
  return count === 1
    ? "1 pieza queda fuera: le falta su imagen o su vídeo."
    : `${count} piezas quedan fuera: les falta su imagen o su vídeo.`
}

export interface DraftFailure {
  readonly id: string
  readonly title: string
  readonly message: string
}

export async function approveDrafts(
  drafts: readonly CalendarEvent[],
  approve: (event: CalendarEvent) => Promise<string | undefined>,
): Promise<readonly DraftFailure[]> {
  const failures: DraftFailure[] = []
  for (const draft of drafts) {
    const message = await approve(draft)
    if (message !== undefined) failures.push({ id: draft.id, title: draft.title, message })
  }
  return failures
}
