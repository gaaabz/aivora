import { isEditableStatus, lacksMedia, MISSING_MEDIA_MESSAGE, type Piece } from "@aivora/contracts"
import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { type JSX, type ReactNode, useEffect, useRef, useState } from "react"

import { CAPTION_LIMITS } from "@/calendar/publication-detail-model"
import { OpenPieceFolder } from "@/clients/client-folder"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { useActiveConversation } from "@/layout/conversation-context"
import { cn } from "@/lib/utils"
import { usePieceDrafts } from "@/lotes/drafts-context"
import { useLotes } from "@/lotes/lotes-context"
import {
  approveTextAndRequest,
  markApproved,
  type PieceReport,
  requestPieceFix,
  scheduleApproved,
  scheduleLote,
} from "@/lotes/piece-actions"
import { approvalLabel } from "@/lotes/piece-approval"
import {
  draftAfterSave,
  editDraft,
  isOutdated,
  keepDraft,
  type PieceDraft,
  type PieceFields,
  pieceFields,
  pieceTimeZone,
  saveDraft,
  suggestedTags,
} from "@/lotes/piece-drafts"
import { type LiveLote, useThreadLotes } from "@/lotes/thread-lotes"
import { ImageVersions } from "@/media/piece-image"

import { ApprovedParts, StatusBadge } from "./live-lote"
import {
  dateLabel,
  loteSummary,
  loteTitle,
  pieceName,
  positionName,
  STATUS_LABELS,
  shownLote,
} from "./live-lote-model"
import { liveThreadId } from "./live-session"
import { useLote } from "./lote-context"
import { LoteCopy } from "./lote-copy"
import { createVisualLabel, fixPrompt, LoteFix, visualPrompt } from "./lote-fix"
import { LoteHashtags } from "./lote-hashtags"
import { LOTE_EMPTY_TEXT } from "./lote-model"
import { LoteSchedule } from "./lote-schedule"
import { NetworkTile } from "./network-tile"
import { PieceMediaFrame } from "./piece-media"
import { useAgentRequest } from "./use-agent-request"

const SECONDARY =
  "h-9 flex-1 rounded-lg border-line-2 bg-transparent px-3 text-(--ink-150) hover:bg-surface-hover aria-disabled:opacity-50"
const PRIMARY = "h-9 flex-1 rounded-lg px-3 aria-disabled:opacity-50"

export interface PanelNotice {
  readonly tone: "error" | "done"
  readonly text: string
}

export function savingNote({ status }: Pick<Piece, "status">): string | undefined {
  switch (status) {
    case "scheduled":
      return "Al guardar, la pieza vuelve a borrador y deja de estar programada. Solo tendrás que aprobar lo que cambie y programarla de nuevo."
    case "approved":
    case "failed":
      return "Al guardar, la pieza vuelve a borrador. Solo tendrás que aprobar lo que cambie."
    default:
      return undefined
  }
}

export function reportTitle(reports: readonly PieceReport[]): string {
  const scheduled = reports.filter(({ outcome }) => outcome === "scheduled").length
  const rejected = reports.filter(({ outcome }) => outcome === "rejected").length
  if (rejected === 0) return "Lote programado."
  const left = `${rejected} ${rejected === 1 ? "pieza quedó" : "piezas quedaron"} sin programar.`
  if (scheduled === 0) return `No se programó ninguna pieza. ${left}`
  return `${scheduled === 1 ? "Se programó 1 pieza" : `Se programaron ${scheduled} piezas`}. ${left}`
}

export interface LoteReportProps {
  readonly pieces: readonly Piece[]
  readonly reports: readonly PieceReport[]
  readonly onDismiss: () => void
}

export function LoteReport({ pieces, reports, onDismiss }: LoteReportProps): JSX.Element {
  const partial = reports.some(({ outcome }) => outcome === "rejected")
  return (
    <div data-slot-name="lote-report" className="flex flex-col gap-2 text-sm">
      <div className="flex items-start gap-2">
        <span className={cn("flex-1 font-medium", partial ? "text-danger" : "text-success")}>
          {reportTitle(reports)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Cerrar el resultado"
          onClick={onDismiss}
          className="size-5 rounded-md text-(--ink-250)"
        >
          <XIcon aria-hidden="true" strokeWidth={2} className="size-3" />
        </Button>
      </div>
      <ul className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-y-auto p-0">
        {pieces.map((piece) => {
          const report = reports.find(({ pieceId }) => pieceId === piece.id)
          return report === undefined ? null : (
            <li key={piece.id} data-outcome={report.outcome} className="text-(--ink-200)">
              {`${positionName(pieces, piece)}: `}
              <span className={report.outcome === "rejected" ? "text-danger" : "text-(--ink-100)"}>
                {report.message}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function CurrentVersion({ piece }: { readonly piece: Piece }): JSX.Element {
  return (
    <div
      role="alert"
      data-slot-name="lote-conflict"
      className="flex flex-none flex-col gap-2 rounded-xl border border-[#FBBF24]/40 bg-surface-block p-3 text-sm text-(--ink-150)"
    >
      <span className="font-medium text-[#FBBF24]">
        La pieza cambió mientras la editabas. Lo que escribiste sigue abajo, sin guardar.
      </span>
      <span className="text-(--ink-250)">
        {`Versión actual · ${STATUS_LABELS[piece.status]} · ${dateLabel(piece.schedule)}`}
      </span>
      <p className="m-0 max-h-40 overflow-y-auto break-words whitespace-pre-wrap">{piece.text}</p>
      {piece.hashtags.length === 0 ? null : (
        <p className="m-0 break-words text-(--ink-200)">{piece.hashtags.join(" ")}</p>
      )}
    </div>
  )
}

function PublishedPiece({ piece }: { readonly piece: Piece }): JSX.Element {
  return (
    <>
      <p className="m-0 text-sm break-words whitespace-pre-wrap text-(--ink-150)">{piece.text}</p>
      <p className="m-0 text-sm break-words text-(--ink-200)">{piece.hashtags.join(" ")}</p>
      <p className="m-0 text-xs text-(--ink-250)">{dateLabel(piece.schedule)}</p>
    </>
  )
}

export interface PieceEditorProps {
  readonly piece: Piece
  readonly draft: PieceDraft | undefined
  readonly request: string
  readonly pieces: readonly Piece[]
  readonly busy: boolean
  readonly onEdit: (fields: Partial<PieceFields>) => void
  readonly onRequest: (text: string) => void
  readonly onSendRequest: () => void
  readonly onCreateVisual: () => void
}

export function PieceEditor({
  piece,
  draft,
  request,
  pieces,
  busy,
  onEdit,
  onRequest,
  onSendRequest,
  onCreateVisual,
}: PieceEditorProps): JSX.Element {
  const fields = pieceFields(piece, draft)
  const caption = [fields.text, fields.hashtags.join(" ")].filter((part) => part !== "")
  return (
    <>
      <div className="-mb-3 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <NetworkTile network={piece.network} size={20} glyph={13} radius={6} />
          <span className="min-w-0 flex-1 truncate font-medium text-(--ink-100)">
            {pieceName(piece)}
          </span>
          <StatusBadge status={piece.status} />
        </div>
        <ApprovedParts piece={piece} />
      </div>
      <PieceMediaFrame
        piece={piece}
        className="overflow-hidden rounded-xl border border-line-subtle"
      />
      <OpenPieceFolder clientId={piece.clientId} pieceId={piece.id} />
      {piece.media.length > 0 || draft !== undefined || !isEditableStatus(piece.status) ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onCreateVisual()
          }}
          className="-mt-3 w-full aria-disabled:opacity-50"
        >
          {createVisualLabel(piece)}
        </Button>
      )}
      {draft === undefined ? (
        <ImageVersions key={`versions:${piece.revision}`} piece={piece} />
      ) : null}
      {piece.failure === undefined ? null : (
        <p className="m-0 text-sm text-danger">{piece.failure}</p>
      )}
      {isOutdated(piece, draft) ? <CurrentVersion piece={piece} /> : null}
      {!isEditableStatus(piece.status) && draft === undefined ? (
        <PublishedPiece piece={piece} />
      ) : (
        <>
          <LoteCopy
            id={piece.id}
            copy={fields.text}
            length={caption.join("\n\n").length}
            limit={CAPTION_LIMITS[piece.network]}
            onCopy={(text) => onEdit({ text })}
          />
          <LoteHashtags
            tags={fields.hashtags}
            draft={fields.tag}
            suggested={suggestedTags(pieces, piece, fields.hashtags)}
            onChange={onEdit}
          />
          <LoteSchedule
            id={piece.id}
            date={fields.date}
            time={fields.time}
            timeZone={pieceTimeZone(piece)}
            onChange={onEdit}
          />
        </>
      )}
      {isEditableStatus(piece.status) ? (
        <LoteFix
          piece={piece}
          request={request}
          unsaved={draft !== undefined}
          busy={busy}
          onRequest={onRequest}
          onSend={onSendRequest}
        />
      ) : null}
    </>
  )
}

export interface LoteFooterProps {
  readonly piece: Piece
  readonly draft: PieceDraft | undefined
  readonly busy: boolean
  readonly working?: boolean
  readonly canSchedule: boolean
  readonly onSave: () => void
  readonly onDiscard: () => void
  readonly onKeep: () => void
  readonly onApprove: () => void
  readonly onSchedule: () => void
  readonly onScheduleLote: () => void
}

export function LoteFooter({
  piece,
  draft,
  busy,
  working = false,
  canSchedule,
  onSave,
  onDiscard,
  onKeep,
  onApprove,
  onSchedule,
  onScheduleLote,
}: LoteFooterProps): JSX.Element {
  const action = (key: string, label: string, onClick: () => void, primary = false) => (
    <Button
      key={key}
      type="button"
      data-slot-name={`lote-${key}`}
      {...(primary ? {} : { variant: "outline" as const })}
      aria-disabled={busy}
      onClick={() => {
        if (!busy) onClick()
      }}
      className={primary ? PRIMARY : SECONDARY}
    >
      {label}
    </Button>
  )
  if (isOutdated(piece, draft)) {
    return (
      <div className="flex gap-2">
        {action("discard", "Usar la actual", onDiscard)}
        {isEditableStatus(piece.status) ? action("keep", "Conservar lo mío", onKeep, true) : null}
      </div>
    )
  }
  if (draft !== undefined) {
    const note = savingNote(piece)
    return (
      <div className="flex flex-col gap-2">
        {note === undefined ? null : (
          <p role="status" className="m-0 text-sm text-[#FBBF24]">
            {note}
          </p>
        )}
        <div className="flex gap-2">
          {action("discard", "Descartar", onDiscard)}
          {action("save", busy ? "Guardando…" : "Guardar cambios", onSave, true)}
        </div>
      </div>
    )
  }
  const pending = ["draft", "failed", "approved"].includes(piece.status)
  const unfinished = pending && lacksMedia(piece)
  const approval = unfinished && working ? undefined : approvalLabel(piece)
  if (!pending && !canSchedule) {
    return <p className="m-0 text-xs text-(--ink-250)">No queda nada por programar en este lote.</p>
  }
  return (
    <div className="flex flex-col gap-2">
      {unfinished ? <p className="m-0 text-sm text-(--ink-200)">{MISSING_MEDIA_MESSAGE}</p> : null}
      <div className="flex gap-2 empty:hidden phone:flex-wrap">
        {approval === undefined ? null : action("approve", approval, onApprove, unfinished)}
        {piece.status === "approved" && !unfinished
          ? action("schedule", "Programar pieza", onSchedule)
          : null}
        {canSchedule
          ? action(
              "program",
              "Programar lote",
              onScheduleLote,
              !unfinished || approval === undefined,
            )
          : null}
      </div>
    </div>
  )
}

interface ThumbProps {
  readonly piece: Piece
  readonly index: number
  readonly selected: boolean
  readonly unsaved: boolean
  readonly onSelect: (id: string) => void
}

function Thumb({ piece, index, selected, unsaved, onSelect }: ThumbProps): JSX.Element {
  const ready = !["draft", "failed", "doubtful"].includes(piece.status)
  return (
    <Button
      type="button"
      variant="ghost"
      data-slot-name="live-lote-thumb"
      aria-pressed={selected}
      aria-label={`Pieza ${index + 1}: ${pieceName(piece)}, ${STATUS_LABELS[piece.status]}${unsaved ? ", con cambios sin guardar" : ""}`}
      onClick={() => onSelect(piece.id)}
      className={cn(
        "h-9 gap-2 rounded-[9px] border-[1.5px] px-2 text-sm text-(--ink-200)",
        selected ? "border-brand" : "border-line-1",
      )}
    >
      <NetworkTile network={piece.network} size={16} glyph={9} radius={5} />
      {index + 1}
      {unsaved ? <span className="size-2 rounded-full bg-[#FBBF24]" /> : null}
      {ready && !unsaved ? (
        <CheckIcon aria-hidden="true" strokeWidth={3} className="size-3 text-success" />
      ) : null}
    </Button>
  )
}

export interface LotePanelFrameProps {
  readonly lote: LiveLote | undefined
  readonly footer?: ReactNode
  readonly children?: ReactNode
  readonly onClose: () => void
}

export function LotePanelFrame({
  lote,
  footer,
  children,
  onClose,
}: LotePanelFrameProps): JSX.Element {
  return (
    <aside
      aria-label="Lote"
      data-side-panel
      data-screen-label="Lote panel"
      className="flex w-(--layout-panel) flex-none flex-col border-l border-line-1 bg-surface-sidebar"
    >
      <header
        className="flex shrink-0 items-center gap-1 pr-3 pl-3"
        style={{ height: "var(--layout-header)" }}
      >
        <div className="flex min-w-0 flex-1 flex-col px-1">
          <span className="text-sm font-semibold text-(--ink-50)">
            {lote === undefined ? "Lote" : loteTitle(lote)}
          </span>
          <span className="truncate text-xs text-(--ink-250)">
            {lote === undefined ? "" : loteSummary(lote)}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Cerrar"
          onClick={onClose}
          className="size-8 rounded-[7px] text-(--ink-250) hover:bg-surface-hover hover:text-(--ink-250)"
        >
          <XIcon aria-hidden="true" strokeWidth={2} className="size-4" />
        </Button>
      </header>
      <Separator className="bg-line-subtle" />
      <ScrollArea className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:block!">
        <div className="flex flex-col gap-6 p-4">{children}</div>
      </ScrollArea>
      {footer}
    </aside>
  )
}

function OpenLotePanel(): JSX.Element {
  const { state, close, select } = useLote()
  const { activeConversationId } = useActiveConversation()
  const threadId = liveThreadId(activeConversationId)
  const { change, pieces: allPieces } = useLotes()
  const { lotes, error } = useThreadLotes(threadId)
  const { edits, requests, setEdit, setRequest, clearRequest } = usePieceDrafts()
  const agent = useAgentRequest(threadId)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<PanelNotice & { readonly pieceId: string }>()
  const [report, setReport] = useState<{
    readonly loteId: string
    readonly reports: readonly PieceReport[]
  }>()
  const body = useRef<HTMLElement>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (!refocus.current || busy) return
    refocus.current = false
    if (document.activeElement === document.body) body.current?.focus()
  })

  const shown = shownLote(lotes, state.selectedId)
  const failure =
    error === undefined ? null : (
      <p role="alert" className="m-0 flex items-center gap-2 text-sm text-danger">
        <TriangleAlertIcon aria-hidden="true" strokeWidth={1.7} className="size-4" />
        {error}
      </p>
    )
  if (shown?.piece === undefined) {
    return (
      <LotePanelFrame lote={shown?.lote} onClose={close}>
        {failure ?? (
          <div className="mt-10 px-4 text-center text-(--ink-250)">{LOTE_EMPTY_TEXT}</div>
        )}
      </LotePanelFrame>
    )
  }

  const { lote, piece } = shown
  const { pieces } = lote
  const draft = edits[piece.id]
  const request = requests[piece.id] ?? ""

  const perform = async (action: () => Promise<PanelNotice | undefined>): Promise<void> => {
    if (busy) return
    refocus.current = true
    setBusy(true)
    setNotice(undefined)
    const next = await action()
    setNotice(next === undefined ? undefined : { ...next, pieceId: piece.id })
    setBusy(false)
  }
  const performStep = (step: Promise<string | undefined>, done: string): Promise<PanelNotice> =>
    step.then((problem) =>
      problem === undefined ? { tone: "done", text: done } : { tone: "error", text: problem },
    )
  const save = (sent: PieceDraft): Promise<void> =>
    perform(async () => {
      const result = await saveDraft(change, piece, sent)
      if ("problem" in result) return { tone: "error", text: result.problem }
      setEdit(piece.id, (current) => draftAfterSave(piece, sent, current, result.saved))
      return { tone: "done", text: "Cambios guardados." }
    })
  const settle = (update: (current: PieceDraft) => PieceDraft | undefined): void => {
    refocus.current = true
    setNotice(undefined)
    setEdit(piece.id, (current) => (current === undefined ? undefined : update(current)))
  }
  const sendVisual = (current: Piece): Promise<string | undefined> =>
    agent.send(visualPrompt(current, positionName(pieces, piece)))
  const sendRequest = (text?: string): Promise<void> =>
    perform(async () => {
      const queued = agent.running
      const problem = await requestPieceFix(change, piece, (current) =>
        text === undefined
          ? sendVisual(current)
          : agent.send(fixPrompt(current, positionName(pieces, piece), text)),
      )
      if (problem !== undefined) return { tone: "error", text: problem }
      if (text === request) clearRequest(piece.id, request)
      return {
        tone: "done",
        text: queued
          ? "Cambio en cola: el agente lo verá cuando termine lo que está haciendo."
          : "Cambio enviado al agente.",
      }
    })
  const program = (): Promise<void> =>
    perform(async () => {
      setReport(undefined)
      const reports = await scheduleLote(change, pieces, (id) => edits[id] !== undefined)
      setReport({ loteId: lote.id, reports })
      return undefined
    })

  const shownNotice =
    notice?.pieceId === piece.id && !(notice.tone === "error" && isOutdated(piece, draft))
      ? notice
      : undefined
  const footer = (
    <div
      data-slot-name="lote-footer"
      className="shrink-0 border-t border-line-1 px-4 py-3 phone:pb-[calc(var(--safe-bottom)+0.75rem)]"
    >
      <div aria-live="polite" className="*:mb-2">
        {report?.loteId === lote.id ? (
          <LoteReport
            pieces={pieces}
            reports={report.reports}
            onDismiss={() => {
              refocus.current = true
              setReport(undefined)
            }}
          />
        ) : null}
        {shownNotice === undefined ? null : (
          <p
            className={cn(
              "m-0 text-sm",
              shownNotice.tone === "error" ? "text-danger" : "text-success",
            )}
          >
            {shownNotice.text}
          </p>
        )}
      </div>
      <LoteFooter
        piece={piece}
        draft={draft}
        busy={busy}
        working={agent.running}
        canSchedule={pieces.some(
          (candidate) =>
            candidate.status !== "scheduled" &&
            isEditableStatus(candidate.status) &&
            !lacksMedia(candidate),
        )}
        onSave={() => {
          if (draft !== undefined) void save(draft)
        }}
        onDiscard={() => settle(() => undefined)}
        onKeep={() => settle((current) => keepDraft(piece, current))}
        onApprove={() =>
          void perform(() =>
            lacksMedia(piece)
              ? performStep(
                  approveTextAndRequest(change, piece, sendVisual),
                  "Texto aprobado. Petición enviada al agente.",
                )
              : performStep(markApproved(change, piece), "Pieza aprobada."),
          )
        }
        onSchedule={() =>
          void perform(() => performStep(scheduleApproved(change, piece), "Pieza programada."))
        }
        onScheduleLote={() => void program()}
      />
    </div>
  )

  return (
    <LotePanelFrame lote={lote} onClose={close} footer={footer}>
      {failure}
      <div className="flex flex-wrap gap-2">
        {pieces.map((candidate, index) => (
          <Thumb
            key={candidate.id}
            piece={candidate}
            index={index}
            selected={candidate.id === piece.id}
            unsaved={edits[candidate.id] !== undefined}
            onSelect={select}
          />
        ))}
      </div>
      <section
        key={piece.id}
        ref={body}
        aria-label={positionName(pieces, piece)}
        tabIndex={-1}
        className="flex flex-col gap-6 outline-none"
      >
        <PieceEditor
          piece={piece}
          draft={draft}
          request={request}
          pieces={allPieces}
          busy={busy}
          onEdit={(fields) => {
            select(piece.id)
            setNotice(undefined)
            setEdit(piece.id, (current) => editDraft(piece, current, fields))
          }}
          onRequest={(text) => {
            select(piece.id)
            setRequest(piece.id, text)
          }}
          onSendRequest={() => void sendRequest(request)}
          onCreateVisual={() => void sendRequest()}
        />
      </section>
    </LotePanelFrame>
  )
}

export function LotePanel(): JSX.Element | null {
  const { state } = useLote()
  return state.open ? <OpenLotePanel /> : null
}
