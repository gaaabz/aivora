import type { CalendarEvent } from "../calendar-model"

export interface CalendarBodyProps {
  readonly anchor: Date
  readonly today: Date
  readonly events: readonly CalendarEvent[]
  readonly selectedId: string | null
  readonly onSelect: (id: string) => void
}
