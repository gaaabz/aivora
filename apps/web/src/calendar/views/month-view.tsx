import { type JSX, type ReactNode, useState } from "react"
import { NetworkTile } from "@/chat/network-tile"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

import { dateKey } from "../today"
import { EventChip, StatusBadge } from "./event-chip"
import {
  dayModalTitle,
  eventsOn,
  isWeekend,
  monthCells,
  moreLabel,
  splitChips,
  WEEKDAY_HEADERS,
} from "./view-model"
import type { CalendarBodyProps } from "./view-props"

export function WeekdayHeader({ labels }: { readonly labels: readonly string[] }): JSX.Element {
  return (
    <div className="grid grid-cols-7 gap-2 max-[1400px]:gap-1">
      {labels.map((label) => (
        <span
          key={label}
          className="flex h-5 items-center pl-2 text-xs font-medium text-(--ink-250)"
        >
          {label}
        </span>
      ))}
    </div>
  )
}

export function DayCell({
  date,
  today,
  label,
  children,
}: {
  readonly date: Date
  readonly today: Date
  readonly label?: string
  readonly children: ReactNode
}): JSX.Element {
  const current = dateKey(date) === dateKey(today)
  return (
    <div
      data-slot-name="calendar-day"
      data-today={current || undefined}
      className={cn(
        "flex min-h-26 min-w-0 flex-col gap-1 rounded-[10px] border p-2 max-[1400px]:p-1",
        isWeekend(date) ? "bg-[#0C0C0D]" : "bg-[#121214]",
        current ? "border-brand" : "border-white/5",
      )}
    >
      <span
        className={cn(
          "px-1 py-1 text-xs",
          current ? "font-semibold text-brand" : "text-(--ink-250)",
        )}
      >
        {label ?? date.getDate()}
      </span>
      {children}
    </div>
  )
}

export function MonthView({
  anchor,
  today,
  events,
  selectedId,
  onSelect,
}: CalendarBodyProps): JSX.Element {
  const [openDay, setOpenDay] = useState<Date | null>(null)
  const modalEvents = openDay === null ? [] : eventsOn(openDay, events)
  return (
    <div
      className="flex min-w-0 flex-1 flex-col gap-2"
      data-slot-name="calendar-body"
      data-calendar-view="month"
    >
      <WeekdayHeader labels={WEEKDAY_HEADERS} />
      <div className="grid min-h-130 auto-rows-auto grid-cols-7 gap-2 max-[1400px]:gap-1">
        {monthCells(anchor).map(({ key, date }) => {
          if (date === null) {
            return <div key={key} className="min-h-26" aria-hidden="true" />
          }
          const { shown, more } = splitChips(eventsOn(date, events))
          return (
            <DayCell key={key} date={date} today={today}>
              {shown.map((event) => (
                <EventChip
                  key={event.id}
                  event={event}
                  selected={selectedId === event.id}
                  onSelect={onSelect}
                />
              ))}
              {more > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  data-slot-name="calendar-more"
                  onClick={() => setOpenDay(date)}
                  className="h-8 justify-start px-2 text-xs font-normal text-muted-foreground"
                >
                  {moreLabel(more)}
                </Button>
              ) : null}
            </DayCell>
          )
        })}
      </div>
      <Dialog
        open={openDay !== null}
        onOpenChange={(open) => (open ? undefined : setOpenDay(null))}
      >
        <DialogContent className="sm:max-w-130">
          <DialogHeader>
            <DialogTitle>
              {openDay === null ? "" : dayModalTitle(openDay, modalEvents.length)}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            {modalEvents.map((event) => (
              <Button
                key={event.id}
                type="button"
                variant="ghost"
                onClick={() => {
                  onSelect(event.id)
                  setOpenDay(null)
                }}
                className="h-auto justify-start gap-3 px-3 py-2 font-normal"
              >
                <NetworkTile network={event.network} size={20} glyph={12} radius={5} />
                <span className="font-mono text-xs text-muted-foreground">{event.time}</span>
                <span className="min-w-0 flex-1 truncate text-left text-sm">{event.title}</span>
                <StatusBadge status={event.status} />
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
