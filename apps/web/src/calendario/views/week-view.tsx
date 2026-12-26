import type { JSX } from "react"

import { shortDate } from "../calendar-model"
import { EventChip } from "./event-chip"
import { DayCell, WeekdayHeader } from "./month-view"
import { eventsOn, WEEKDAY_HEADERS, weekDays } from "./view-model"
import type { CalendarBodyProps } from "./view-props"

export function WeekView({
  anchor,
  today,
  events,
  selectedId,
  onSelect,
}: CalendarBodyProps): JSX.Element {
  const days = weekDays(anchor)
  return (
    <div
      className="flex min-w-0 flex-1 flex-col gap-2"
      data-slot-name="calendar-body"
      data-calendar-view="semana"
    >
      <WeekdayHeader labels={WEEKDAY_HEADERS} />
      <div className="grid min-h-130 grid-cols-7 gap-2 max-[1400px]:gap-1">
        {days.map((date) => (
          <DayCell key={shortDate(date)} date={date} today={today} label={shortDate(date)}>
            {eventsOn(date, events).map((event) => (
              <EventChip
                key={event.id}
                event={event}
                selected={selectedId === event.id}
                onSelect={onSelect}
              />
            ))}
          </DayCell>
        ))}
      </div>
    </div>
  )
}
