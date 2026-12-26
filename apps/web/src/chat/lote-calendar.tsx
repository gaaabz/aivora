import { CalendarDaysIcon } from "lucide-react"
import type { JSX } from "react"

import { dateKey } from "@/calendario/today"
import { WEEKDAY_HEADERS } from "@/calendario/views/view-model"
import { Button } from "@/components/ui/button"
import { pieceTitle } from "@/graficas/library-model"
import { cn } from "@/lib/utils"

import { LoteBlockHeader } from "./lote-block-header"
import { calendarDays, calendarTitle, type DatedPiece, networkCounts } from "./lote-calendar-model"
import { NETWORK_NAMES, NetworkTile } from "./network-tile"

export interface LoteCalendarProps {
  readonly pieces: readonly DatedPiece[]
  readonly today: Date
  readonly onOpen: (pieceId: string) => void
  readonly onOpenCalendar: () => void
}

export function LoteCalendar({
  pieces,
  today,
  onOpen,
  onOpenCalendar,
}: LoteCalendarProps): JSX.Element {
  return (
    <section
      aria-label="Calendario del lote"
      data-slot-name="lote-calendar-strip"
      className="overflow-hidden rounded-2xl border border-line-2 bg-surface-block"
    >
      <LoteBlockHeader
        icon={CalendarDaysIcon}
        title={calendarTitle(pieces)}
        action={
          <Button type="button" variant="outline" size="sm" onClick={onOpenCalendar}>
            Abrir calendario
          </Button>
        }
      >
        <span className="flex flex-wrap gap-3">
          {networkCounts(pieces).map(([network, count]) => (
            <span key={network} className="flex items-center gap-1">
              <NetworkTile
                network={network}
                size={16}
                glyph={10}
                radius={4}
                label={NETWORK_NAMES[network]}
              />
              {count}
            </span>
          ))}
        </span>
      </LoteBlockHeader>
      <div className="overflow-x-auto p-3">
        <div className="grid grid-cols-[repeat(7,minmax(60px,1fr))] gap-1">
          {WEEKDAY_HEADERS.map((label) => (
            <span key={label} className="px-2 py-1 text-xs text-(--ink-250)">
              {label}
            </span>
          ))}
          {calendarDays(pieces).map((day) => {
            const key = dateKey(day)
            const current = key === dateKey(today)
            return (
              <div
                key={key}
                className={cn(
                  "flex min-h-18 min-w-0 flex-col gap-1 rounded-lg border bg-surface-card p-1",
                  current ? "border-brand" : "border-line-subtle",
                )}
              >
                <span
                  className={cn(
                    "px-1 text-xs",
                    current ? "font-semibold text-brand" : "text-(--ink-250)",
                  )}
                >
                  {day.getDate()}
                </span>
                {pieces
                  .filter(({ schedule }) => schedule.date === key)
                  .map((piece) => (
                    <button
                      key={piece.id}
                      type="button"
                      title={pieceTitle(piece)}
                      onClick={() => onOpen(piece.id)}
                      className="flex cursor-pointer flex-col gap-1 rounded-md bg-surface-hover p-1 text-left text-xs outline-none hover:bg-(--ink-500) focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex flex-wrap items-center gap-1 font-mono text-(--ink-150)">
                        <NetworkTile network={piece.network} size={16} glyph={10} radius={4} />
                        {piece.schedule.time}
                      </span>
                      <span className="truncate text-(--ink-200)">{pieceTitle(piece)}</span>
                    </button>
                  ))}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
