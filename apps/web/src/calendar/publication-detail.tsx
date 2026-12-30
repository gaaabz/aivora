import {
  isEditableStatus,
  lacksMedia,
  MISSING_MEDIA_MESSAGE,
  type PieceSchedule,
} from "@aivora/contracts"
import { X } from "lucide-react"
import { type JSX, useState } from "react"
import { NETWORK_NAMES, NetworkTile } from "@/chat/network-tile"
import { PieceMediaFrame } from "@/chat/piece-media"
import { OpenPieceFolder } from "@/clients/client-folder"
import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { reschedules } from "@/lotes/piece-actions"
import { approvedLabel } from "@/lotes/piece-approval"
import { ImageVersions } from "@/media/piece-image"
import { MetaPublication } from "@/publications/meta-publication"

import { type CalendarEvent, STATUS } from "./calendar-model"
import { approveLabel, detailChars, detailWhen } from "./publication-detail-model"
import { ScheduleEditor } from "./schedule-editor"
import { STATUS_ICONS } from "./status-icons"

export interface PublicationDetailBodyProps {
  readonly event: CalendarEvent
  readonly busy: boolean
  readonly error: string | undefined
  readonly onApprove: () => void
  readonly onReschedule: (schedule: PieceSchedule) => void
  readonly onAskAgent: (() => void) | undefined
  readonly onStarted?: () => void
}

function DetailRow({
  label,
  value,
  mono,
}: {
  readonly label: string
  readonly value: string
  readonly mono?: boolean
}): JSX.Element {
  return (
    <div className="flex items-center justify-between border-white/6 border-t px-3 py-2 first:border-t-0">
      <span className="text-(--ink-250)">{label}</span>
      <span className={mono ? "font-mono text-[#E4E4E7]" : "text-[#E4E4E7]"}>{value}</span>
    </div>
  )
}

export function PublicationDetailBody({
  event,
  busy,
  error,
  onApprove,
  onReschedule,
  onAskAgent,
  onStarted,
}: PublicationDetailBodyProps): JSX.Element {
  const { piece, status, format } = event
  const meta = STATUS[status]
  const StatusIcon = STATUS_ICONS[status]
  const approve = approveLabel(event)
  const approved = approvedLabel(piece)
  const unfinished = isEditableStatus(status) && lacksMedia(piece)

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-slot-name="publication-detail">
      <div className="flex h-14 flex-none items-center gap-3 border-white/4 border-b pr-3 pl-4">
        <NetworkTile network={event.network} size={24} glyph={14} radius={7} />
        <SheetTitle className="flex-1 font-semibold text-[#EDEDEF] text-base">
          {NETWORK_NAMES[event.network]}
        </SheetTitle>
        <SheetClose asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Cerrar"
            className="size-8 rounded-[7px] text-(--ink-250) hover:bg-[#1C1C1F] hover:text-[#EDEDEF]"
          >
            <X className="size-4" />
          </Button>
        </SheetClose>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {piece.media.length > 0 ? (
          <PieceMediaFrame piece={piece} className="rounded-xl border border-white/6" />
        ) : (
          <div className="relative flex items-center justify-center rounded-xl border border-white/6 bg-[#0B0B0C] p-4">
            <span className="absolute top-2 left-2 rounded-sm border border-line-1 bg-surface-control px-2 py-1 font-mono text-(--ink-200) text-xs">
              {format}
            </span>
            <div
              aria-hidden="true"
              className="h-56 max-w-full rounded-md border border-white/8 bg-[repeating-linear-gradient(135deg,#17171A_0_8px,#121214_8px_16px)] shadow-media"
              style={{ aspectRatio: event.aspect }}
            />
          </div>
        )}
        <ImageVersions key={`versions:${piece.revision}`} piece={piece} />
        <OpenPieceFolder key={`folder:${piece.id}`} clientId={piece.clientId} pieceId={piece.id} />
        <div className="flex flex-col gap-2">
          <span className="line-clamp-2 text-pretty font-semibold text-[#EDEDEF] text-base tracking-[-0.01em]">
            {event.title}
          </span>
          <span
            className="flex h-6 items-center gap-1 self-start rounded-[11px] px-2 text-xs"
            style={{ background: meta.background, color: meta.color }}
          >
            <StatusIcon className="size-3" />
            {meta.label}
          </span>
          {piece.failure === undefined ? null : (
            <span className="text-[#FCA5A5] text-sm">{piece.failure}</span>
          )}
          {approved === undefined ? null : <span className="text-success text-xs">{approved}</span>}
          {unfinished ? (
            <span className="text-(--ink-200) text-sm">{MISSING_MEDIA_MESSAGE}</span>
          ) : null}
        </div>
        <div className="flex flex-col rounded-[10px] border border-white/7 bg-[#0F0F11]">
          <DetailRow
            label="Fecha"
            value={event.date === undefined ? "Sin fecha" : detailWhen(event.date)}
          />
          {piece.schedule === undefined ? null : (
            <>
              <DetailRow label="Hora" value={event.time} mono />
              <DetailRow label="Zona horaria" value={piece.schedule.timeZone} />
            </>
          )}
          <DetailRow label="Formato" value={format} />
          <DetailRow label="Cliente" value={event.client?.name ?? ""} />
        </div>
        <MetaPublication
          key={`meta:${piece.revision}`}
          piece={piece}
          {...(onStarted === undefined ? {} : { onStarted })}
        />
        {isEditableStatus(status) && !(unfinished && reschedules(piece)) ? (
          <ScheduleEditor
            key={piece.revision}
            status={status}
            schedule={piece.schedule}
            busy={busy}
            onSave={onReschedule}
          />
        ) : null}
        <div className="flex flex-col gap-2">
          <span className="font-medium text-(--ink-250) text-xs">Copy</span>
          <p className="m-0 whitespace-pre-line text-pretty rounded-[10px] border border-white/6 bg-[#131315] p-3 text-[#D4D4D8]">
            {event.caption}
          </p>
          <span className="self-end font-mono text-(--ink-250) text-xs">{detailChars(event)}</span>
        </div>
      </div>
      {error === undefined ? null : (
        <p role="alert" className="flex-none px-4 pb-3 text-[#FCA5A5] text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-none gap-2 border-white/6 border-t px-4 py-3">
        {onAskAgent === undefined ? null : (
          <Button
            variant="outline"
            className="h-8 flex-1 rounded-lg border-white/8 bg-transparent font-medium text-[#D4D4D8] hover:bg-[#151517]"
            onClick={onAskAgent}
          >
            Pedir un cambio
          </Button>
        )}
        {approve !== undefined ? (
          <Button className="h-8 flex-1 rounded-lg" disabled={busy} onClick={onApprove}>
            {busy ? "Guardando…" : approve}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function detailSheetHandlers(
  onClose: () => void,
  onReturnFocus: () => void,
): {
  readonly onOpenChange: (open: boolean) => void
  readonly onCloseAutoFocus: (focusEvent: Event) => void
} {
  return {
    onOpenChange: (open) => {
      if (!open) onClose()
    },
    onCloseAutoFocus: (focusEvent) => {
      focusEvent.preventDefault()
      onReturnFocus()
    },
  }
}

export function detailEscapeListener(onClose: () => void): (keyEvent: KeyboardEvent) => void {
  return (keyEvent) => {
    if (keyEvent.key !== "Escape") return
    keyEvent.preventDefault()
    onClose()
  }
}

export interface FocusRoot {
  readonly querySelector: (selector: string) => { focus: () => void } | null
}

export function focusOpeningEvent(root: FocusRoot, eventId: string | null): boolean {
  if (eventId === null) return false
  const chip = root.querySelector(`[data-slot-name="calendar-event"][data-event-id="${eventId}"]`)
  if (chip === null) return false
  chip.focus()
  return true
}

export interface PublicationDetailProps {
  readonly event: CalendarEvent | null
  readonly onApprove: (event: CalendarEvent) => Promise<string | undefined>
  readonly onReschedule: (
    event: CalendarEvent,
    schedule: PieceSchedule,
  ) => Promise<string | undefined>
  readonly onAskAgent: (() => void) | undefined
  readonly onClose: () => void
  readonly onReturnFocus: () => void
}

type DetailPanelProps = Pick<
  PublicationDetailProps,
  "onApprove" | "onReschedule" | "onAskAgent" | "onClose"
> & { readonly event: CalendarEvent }

function DetailPanel({
  event,
  onApprove,
  onReschedule,
  onAskAgent,
  onClose,
}: DetailPanelProps): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const run = async (action: Promise<string | undefined>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    setError(await action)
    setBusy(false)
  }
  return (
    <PublicationDetailBody
      event={event}
      busy={busy}
      error={error}
      onApprove={() => void run(onApprove(event))}
      onReschedule={(schedule) => void run(onReschedule(event, schedule))}
      onAskAgent={onAskAgent}
      onStarted={onClose}
    />
  )
}

export function PublicationDetail({
  event,
  onApprove,
  onReschedule,
  onAskAgent,
  onClose,
  onReturnFocus,
}: PublicationDetailProps): JSX.Element {
  const [shown, setShown] = useState(event)
  if (event !== null && event !== shown) setShown(event)
  const handlers = detailSheetHandlers(onClose, onReturnFocus)

  return (
    <Sheet open={event !== null} onOpenChange={handlers.onOpenChange}>
      {shown ? (
        <SheetContent
          side="right"
          showCloseButton={false}
          aria-describedby={undefined}
          onCloseAutoFocus={handlers.onCloseAutoFocus}
          className="w-100 gap-0 border-white/6 bg-[#0E0E10] p-0 text-sm sm:max-w-100"
        >
          <DetailPanel
            key={shown.id}
            event={shown}
            onApprove={onApprove}
            onReschedule={onReschedule}
            onAskAgent={onAskAgent}
            onClose={onClose}
          />
        </SheetContent>
      ) : null}
    </Sheet>
  )
}
