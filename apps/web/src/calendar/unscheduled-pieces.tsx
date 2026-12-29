import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import type { Lotes } from "@/lotes/lotes-context"

import { DayEventChip } from "./views/event-chip"
import type { CalendarBodyProps } from "./views/view-props"

export function UnscheduledPieces({
  events,
  selectedId,
  onSelect,
}: Pick<CalendarBodyProps, "events" | "selectedId" | "onSelect">): JSX.Element | null {
  const undated = events.filter((event) => event.date === undefined)
  if (undated.length === 0) return null
  return (
    <section
      aria-label="Sin programar"
      data-slot-name="calendar-unscheduled"
      className="flex flex-none flex-col gap-2"
    >
      <h2 className="m-0 text-base font-semibold">{`Sin programar · ${undated.length}`}</h2>
      {undated.map((event) => (
        <DayEventChip
          key={event.id}
          event={event}
          selected={selectedId === event.id}
          onSelect={onSelect}
        />
      ))}
    </section>
  )
}

export function LotesNotice({ status, pieces, error, reload }: Lotes): JSX.Element | null {
  if (status === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm text-[#FCA5A5]">
        <span>{`No se pudieron cargar los lotes. ${error ?? ""}`}</span>
        <Button type="button" variant="outline" size="xs" onClick={() => void reload()}>
          Reintentar
        </Button>
      </div>
    )
  }
  if (status === "ready" || pieces.length > 0) return null
  return (
    <div
      role="status"
      data-slot-name="lotes-loading"
      className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground"
    >
      Cargando lotes…
    </div>
  )
}
