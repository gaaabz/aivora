import { type CalendarEvent, shortDate, WEEKDAYS } from "../calendar-model"
import { dateFromKey, dateKey } from "../today"

export interface ListRow {
  readonly dayLabel: string
  readonly event: CalendarEvent
}

export function listRows(anchor: Date, events: readonly CalendarEvent[]): readonly ListRow[] {
  const month = dateKey(anchor).slice(0, 7)
  return events.flatMap((event) => {
    if (!event.date?.startsWith(month)) return []
    const date = dateFromKey(event.date)
    return [{ event, dayLabel: `${WEEKDAYS[date.getDay()]} ${shortDate(date)}` }]
  })
}
