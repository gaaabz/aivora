import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react"
import type { JSX, ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { CALENDAR_VIEWS, type CalendarView, navTitles, periodLabel } from "./calendar-model"

export interface CalendarHeaderProps {
  readonly view: CalendarView
  readonly anchor: Date
  readonly onViewChange: (view: CalendarView) => void
  readonly onPrev: () => void
  readonly onNext: () => void
  readonly onToday: () => void
  readonly clients: ReactNode
  readonly summary: string
  readonly filters: ReactNode
  readonly actions: ReactNode
  readonly onAskAgent?: (() => void) | undefined
}

function isCalendarView(value: string): value is CalendarView {
  return CALENDAR_VIEWS.some((view) => view.id === value)
}

export function CalendarHeader({
  view,
  anchor,
  onViewChange,
  onPrev,
  onNext,
  onToday,
  clients,
  summary,
  filters,
  actions,
  onAskAgent,
}: CalendarHeaderProps): JSX.Element {
  const titles = navTitles(view)
  return (
    <>
      <div
        className="flex min-h-14 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/[0.04] py-1 pr-4 pl-6"
        data-slot-name="calendar-header"
      >
        <h1 className="m-0 text-lg font-semibold">Calendario</h1>
        {clients}
        <div className="flex-1" />
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={(value) => {
            if (isCalendarView(value)) onViewChange(value)
          }}
          aria-label="Vista"
          className="gap-1 rounded-lg border border-white/[0.06] bg-surface-block p-1"
        >
          {CALENDAR_VIEWS.map((option) => (
            <ToggleGroupItem
              key={option.id}
              value={option.id}
              className="h-8 rounded-md px-3 text-sm text-muted-foreground data-[state=on]:bg-surface-selected data-[state=on]:text-foreground data-[spacing=0]:first:rounded-md data-[spacing=0]:last:rounded-md"
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {onAskAgent === undefined ? null : (
          <Button variant="outline" size="sm" className="gap-2 px-3" onClick={onAskAgent}>
            <Sparkles className="size-4" aria-hidden="true" />
            Pedir al agente
          </Button>
        )}
      </div>
      <div
        className="@container flex min-h-14 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/[0.04] py-1 pr-4 pl-6"
        data-slot-name="calendar-period"
      >
        {view === "tablero" ? null : (
          <>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-8 text-muted-foreground"
                title={titles.prev}
                aria-label={titles.prev}
                onClick={onPrev}
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-8 text-muted-foreground"
                title={titles.next}
                aria-label={titles.next}
                onClick={onNext}
              >
                <ChevronRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
            <span className="min-w-36 text-base font-semibold tracking-[-0.01em]">
              {periodLabel(view, anchor)}
            </span>
            <Button variant="outline" size="xs" className="h-8 px-3" onClick={onToday}>
              Hoy
            </Button>
          </>
        )}
        <span role="status" className="text-xs text-(--ink-250)">
          {summary}
        </span>
        <div className="flex-1" />
        {filters}
        {actions}
      </div>
    </>
  )
}
