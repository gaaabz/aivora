import type { JSX } from "react"

import { cn } from "@/lib/utils"

import { DayEventChip } from "./event-chip"
import { dayHours, eventsAtHour, eventsOn } from "./view-model"
import type { CalendarBodyProps } from "./view-props"

export const DAY_EMPTY = "Sin publicaciones este día."

export function DayView({ anchor, events, selectedId, onSelect }: CalendarBodyProps): JSX.Element {
  const dayEvents = eventsOn(anchor, events)
  return (
    <div
      className="flex min-w-0 flex-1 flex-col"
      data-slot-name="calendar-body"
      data-calendar-view="day"
    >
      <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#0F0F11]">
        {dayHours(dayEvents).map((hour, index) => (
          <div
            key={hour}
            data-slot-name="calendar-hour"
            className={cn(
              "grid min-h-14 grid-cols-[64px_minmax(0,1fr)] gap-3 pr-4",
              index > 0 && "border-t border-white/5",
            )}
          >
            <span className="pt-3 pl-4 font-mono text-xs text-(--ink-250)">{hour}</span>
            <div className="flex min-w-0 flex-col gap-2 py-2">
              {eventsAtHour(hour, dayEvents).map((event) => (
                <DayEventChip
                  key={event.id}
                  event={event}
                  selected={selectedId === event.id}
                  onSelect={onSelect}
                />
              ))}
            </div>
          </div>
        ))}
        {dayEvents.length === 0 ? (
          <p className="border-t border-white/[0.06] pt-5 pb-7 text-center text-(--ink-250)">
            {DAY_EMPTY}
          </p>
        ) : null}
      </div>
    </div>
  )
}
