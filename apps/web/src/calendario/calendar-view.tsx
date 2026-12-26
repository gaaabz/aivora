import type { Piece, PieceNetwork } from "@aivora/contracts"
import { type JSX, useEffect, useMemo, useRef, useState } from "react"

import { browserStorage } from "@/chat/model-picker"
import { ZOOM_SELECTOR } from "@/chat/piece-zoom"
import { useClients } from "@/clients/clients-context"
import { ClientsNotice } from "@/clients/clients-notice"
import { useLotes } from "@/lotes/lotes-context"
import { approvePiece, reschedulePiece } from "@/lotes/piece-actions"

import { ApproveDrafts } from "./approve-drafts"
import { approveDrafts, draftsInPeriod, eventsInPeriod } from "./approve-drafts-model"
import {
  calendarNetworks,
  chosenOptions,
  clientKey,
  clientOptions,
  periodSummary,
  readHiddenClients,
  saveHiddenClients,
} from "./calendar-filters"
import { CalendarHeader } from "./calendar-header"
import {
  type CalendarEvent,
  type CalendarView as CalendarViewId,
  calendarEvents,
  shiftPeriod,
} from "./calendar-model"
import { CalendarNotice } from "./calendar-notice"
import { ClientChecklist } from "./client-checklist"
import { NetworkFilters } from "./network-filters"
import { detailEscapeListener, focusOpeningEvent, PublicationDetail } from "./publication-detail"
import { useToday } from "./today"
import { LotesNotice, UnscheduledPieces } from "./unscheduled-pieces"
import { BoardView } from "./views/board-view"
import { DayView } from "./views/day-view"
import { ListView } from "./views/list-view"
import { MonthView } from "./views/month-view"
import type { CalendarBodyProps } from "./views/view-props"
import { WeekView } from "./views/week-view"

const BODIES: Record<
  Exclude<CalendarViewId, "tablero">,
  (props: CalendarBodyProps) => JSX.Element
> = {
  dia: DayView,
  semana: WeekView,
  mes: MonthView,
  lista: ListView,
}

export interface CalendarViewProps {
  readonly initialView?: CalendarViewId
  readonly initialAnchor?: Date
  readonly initialSelectedId?: string
  readonly onSelectEvent?: (id: string | null) => void
  readonly onNewChat?: () => void
  readonly askAgent?: (piece: Piece) => (() => void) | undefined
}

export function CalendarView({
  initialView = "mes",
  initialAnchor,
  initialSelectedId,
  onSelectEvent,
  onNewChat,
  askAgent,
}: CalendarViewProps): JSX.Element {
  const [view, setView] = useState<CalendarViewId>(initialView)
  const today = useToday()
  const directory = useClients()
  const lotes = useLotes()
  const { pieces, reload, change } = lotes
  const [pickedAnchor, setPickedAnchor] = useState(() => {
    const date = pieces.find(({ id }) => id === initialSelectedId)?.schedule?.date
    return initialAnchor ?? (date === undefined ? undefined : new Date(`${date}T00:00`))
  })
  const anchor = pickedAnchor ?? today
  useEffect(() => {
    void reload()
  }, [reload])
  const allEvents = useMemo(
    () => calendarEvents(pieces, directory.clients),
    [pieces, directory.clients],
  )
  const [hiddenClients, setHiddenClients] = useState(() => readHiddenClients(browserStorage()))
  const [hiddenNetworks, setHiddenNetworks] = useState<readonly PieceNetwork[]>([])
  const options = useMemo(() => clientOptions(pieces, directory), [pieces, directory])
  const networks = calendarNetworks(pieces)
  const chooseClients = (hidden: readonly string[]) => {
    setHiddenClients(hidden)
    saveHiddenClients(browserStorage(), hidden)
  }
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null)
  const openerRef = useRef<string | null>(initialSelectedId ?? null)
  const selectEvent = (id: string) => {
    const next = selectedId === id ? null : id
    if (next !== null) openerRef.current = id
    setSelectedId(next)
    onSelectEvent?.(next)
  }
  const closeDetail = () => {
    setSelectedId(null)
    onSelectEvent?.(null)
  }
  const detailOpen = selectedId !== null
  useEffect(() => {
    if (!detailOpen) return
    const closeOnEscape = detailEscapeListener(() => {
      setSelectedId(null)
      onSelectEvent?.(null)
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector(ZOOM_SELECTOR) === null) closeOnEscape(event)
    }
    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [detailOpen, onSelectEvent])
  const Body = view === "tablero" ? undefined : BODIES[view]
  const clientEvents = allEvents.filter(
    ({ piece }) => !hiddenClients.includes(clientKey(piece.clientId, directory)),
  )
  const events = clientEvents.filter(({ network }) => !hiddenNetworks.includes(network))
  const unknown = pieces.length === 0 && lotes.status !== "ready"
  const summary = unknown
    ? lotes.status === "loading"
      ? "Cargando lotes…"
      : ""
    : periodSummary(eventsInPeriod(view, anchor, events))
  const drafts = draftsInPeriod(view, anchor, events)
  const selectedEvent = allEvents.find((event) => event.id === selectedId) ?? null
  const approve = (event: CalendarEvent) => approvePiece(change, event.piece)
  const approveAll = (
    <ApproveDrafts
      drafts={drafts}
      {...(view === "tablero" ? { trigger: "Aprobar todo" } : {})}
      onApprove={(ready) => approveDrafts(ready, approve)}
    />
  )

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot-name="calendar"
      data-calendar-view={view}
    >
      <CalendarHeader
        view={view}
        anchor={anchor}
        onViewChange={setView}
        onPrev={() => setPickedAnchor(shiftPeriod(view, anchor, -1))}
        onNext={() => setPickedAnchor(shiftPeriod(view, anchor, 1))}
        onToday={() => setPickedAnchor(undefined)}
        clients={
          <ClientChecklist options={options} hidden={hiddenClients} onChange={chooseClients} />
        }
        summary={summary}
        filters={
          <NetworkFilters
            networks={networks}
            events={eventsInPeriod(view, anchor, clientEvents)}
            hidden={hiddenNetworks}
            onChange={setHiddenNetworks}
          />
        }
        onAskAgent={onNewChat}
        actions={view === "tablero" ? null : approveAll}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto pt-4 pr-4 pb-5 pl-6 max-[1200px]:pl-4">
        {directory.status === "error" ? <ClientsNotice {...directory} /> : null}
        {lotes.status === "error" ? <LotesNotice {...lotes} /> : null}
        <CalendarNotice
          noClients={options.length > 0 && chosenOptions(options, hiddenClients).length === 0}
          noNetworks={networks.every((network) => hiddenNetworks.includes(network))}
          noPieces={lotes.status === "ready" && pieces.length === 0}
          onShowClients={() => chooseClients([])}
          onShowNetworks={() => setHiddenNetworks([])}
        />
        {Body === undefined ? (
          <div className="flex min-h-80 flex-1">
            <BoardView
              events={events}
              approveAll={approveAll}
              selectedId={selectedId}
              onSelect={selectEvent}
            />
          </div>
        ) : (
          <>
            <div className="flex flex-1">
              <Body
                anchor={anchor}
                today={today}
                events={events}
                selectedId={selectedId}
                onSelect={selectEvent}
              />
            </div>
            <UnscheduledPieces events={events} selectedId={selectedId} onSelect={selectEvent} />
          </>
        )}
      </div>
      <PublicationDetail
        event={selectedEvent}
        onApprove={approve}
        onReschedule={(event, schedule) => reschedulePiece(change, event.piece, schedule)}
        onAskAgent={selectedEvent === null ? undefined : askAgent?.(selectedEvent.piece)}
        onClose={closeDetail}
        onReturnFocus={() => focusOpeningEvent(document, openerRef.current)}
      />
    </div>
  )
}
