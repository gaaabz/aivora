import { type JSX, type ReactNode, useState } from "react"

import { NETWORK_NAMES, NetworkTile } from "@/chat/network-tile"
import { PieceMediaFrame } from "@/chat/piece-media"
import { ClientAvatar } from "@/clients/client-avatar"
import { Button } from "@/components/ui/button"
import { useNear } from "@/graficas/use-near"
import { cn } from "@/lib/utils"

import { type CalendarEvent, STATUS, shortDate, WEEKDAYS } from "../calendar-model"
import { detailWhen } from "../publication-detail-model"
import { dateFromKey } from "../today"
import { type BoardColumn, boardColumns, captionRest } from "./board-model"

const PAGE = 20

interface BoardCardProps {
  readonly event: CalendarEvent
  readonly showStatus: boolean
  readonly selected: boolean
  readonly onSelect: (id: string) => void
}

function BoardCard({ event, showStatus, selected, onSelect }: BoardCardProps): JSX.Element {
  const { piece, client, network, status, date } = event
  const { ref, near } = useNear<HTMLLIElement>("board-scroll")
  const day = date === undefined ? undefined : dateFromKey(date)
  const rest = captionRest(event)
  return (
    <li ref={ref} className="flex min-w-0">
      <button
        type="button"
        data-slot-name="calendar-event"
        data-event-id={event.id}
        aria-pressed={selected}
        onClick={() => onSelect(event.id)}
        className={cn(
          "flex w-full min-w-0 cursor-pointer flex-col gap-2 rounded-lg border bg-surface-card p-2 text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          selected ? "border-(--line-strong) bg-surface-selected" : "border-line-1",
        )}
      >
        {near || piece.media.length === 0 ? (
          <PieceMediaFrame
            piece={piece}
            still
            badge={event.format}
            className="h-48 rounded-md px-2 py-2"
          />
        ) : (
          <span className="h-48 w-full flex-none rounded-md bg-surface-media" />
        )}
        <span className="line-clamp-2 w-full text-sm font-medium break-words text-(--ink-50)">
          {event.title}
        </span>
        {rest === "" ? null : (
          <span className="line-clamp-2 w-full text-xs break-words text-(--ink-250)">{rest}</span>
        )}
        {showStatus ? (
          <span className="text-xs" style={{ color: STATUS[status].color }}>
            {STATUS[status].label}
          </span>
        ) : null}
        <span className="mt-auto flex w-full items-center gap-2">
          <NetworkTile
            network={network}
            size={20}
            glyph={12}
            radius={6}
            label={NETWORK_NAMES[network]}
          />
          {client === undefined ? null : (
            <span title={client.name} className="flex flex-none">
              <ClientAvatar client={client} className="size-5" />
              <span className="sr-only">{client.name}</span>
            </span>
          )}
          <span
            title={date === undefined ? undefined : `${detailWhen(date)} · ${event.time}`}
            className="ml-auto truncate text-xs text-(--ink-200)"
          >
            {day === undefined ? "Sin fecha" : `${WEEKDAYS[day.getDay()]} ${shortDate(day)}`}
          </span>
        </span>
      </button>
    </li>
  )
}

function Column({
  column: { id, label, events },
  action,
  selectedId,
  onSelect,
}: {
  readonly column: BoardColumn
  readonly action: ReactNode
  readonly selectedId: string | null
  readonly onSelect: (id: string) => void
}): JSX.Element {
  const [limit, setLimit] = useState(PAGE)
  const hidden = events.length - limit
  return (
    <section
      aria-labelledby={`board-${id}`}
      className="flex min-h-0 min-w-0 flex-col gap-2 rounded-xl border border-line-1 bg-surface-block p-2"
    >
      <div className="flex h-8 flex-none items-center gap-2 px-1">
        <span
          aria-hidden="true"
          className="size-2 flex-none rounded-full"
          style={{ background: STATUS[id].color }}
        />
        <h2 id={`board-${id}`} className="m-0 text-sm font-semibold">
          {label}
        </h2>
        <span className="text-xs text-(--ink-250)">{events.length}</span>
        {action}
      </div>
      {events.length === 0 ? (
        <p className="m-0 py-6 text-center text-xs text-(--ink-250)">Nada por aquí</p>
      ) : (
        <div data-slot-name="board-scroll" className="min-h-0 flex-1 overflow-y-auto">
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2 p-0">
            {events.slice(0, limit).map((event) => (
              <BoardCard
                key={event.id}
                event={event}
                showStatus={event.status !== id}
                selected={event.id === selectedId}
                onSelect={onSelect}
              />
            ))}
          </ul>
          {hidden > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setLimit(limit + PAGE)}
              className="mt-2 w-full text-(--ink-200)"
            >
              {`Ver ${Math.min(hidden, PAGE)} más`}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}

export interface BoardViewProps {
  readonly events: readonly CalendarEvent[]
  readonly approveAll: ReactNode
  readonly selectedId: string | null
  readonly onSelect: (id: string) => void
}

export function BoardView({
  events,
  approveAll,
  selectedId,
  onSelect,
}: BoardViewProps): JSX.Element {
  return (
    <div
      data-slot-name="calendar-body"
      data-calendar-view="tablero"
      className="grid min-w-0 flex-1 grid-cols-[repeat(3,minmax(256px,1fr))] grid-rows-[minmax(0,1fr)] gap-3 overflow-x-auto"
    >
      {boardColumns(events).map((column) => (
        <Column
          key={column.id}
          column={column}
          action={column.id === "draft" ? approveAll : null}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}
