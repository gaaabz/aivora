import { lacksMedia, type Piece } from "@aivora/contracts"
import { CalendarIcon, CheckIcon, LayersIcon } from "lucide-react"
import { type JSX, useState } from "react"
import { ApproveDrafts } from "@/calendario/approve-drafts"
import { approveDrafts } from "@/calendario/approve-drafts-model"
import { calendarEvents } from "@/calendario/calendar-model"
import { CAPTION_LIMITS } from "@/calendario/publication-detail-model"
import { useToday } from "@/calendario/today"
import { useClients } from "@/clients/clients-context"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import { cn } from "@/lib/utils"
import { usePieceDrafts } from "@/lotes/drafts-context"
import { useLotes } from "@/lotes/lotes-context"
import { approveTextAndRequest, markApproved, requestPieceFix } from "@/lotes/piece-actions"
import { approvalLabel, approvedLabel } from "@/lotes/piece-approval"
import type { LiveLote } from "@/lotes/thread-lotes"
import {
  dateLabel,
  loteSummary,
  loteTitle,
  mediaLabel,
  pieceName,
  positionName,
  preparingLabel,
  STATUS_LABELS,
} from "./live-lote-model"
import { liveThreadId } from "./live-session"
import { LoteBlockHeader } from "./lote-block-header"
import { LoteCalendar } from "./lote-calendar"
import { datedPieces } from "./lote-calendar-model"
import { useLote } from "./lote-context"
import { createVisualLabel, visualPrompt } from "./lote-fix"
import { NetworkTile } from "./network-tile"
import { mediaSize, PieceMediaFrame } from "./piece-media"
import { useAgentRequest } from "./use-agent-request"

const CARD_PIECES = 6

export function StatusBadge({ status }: Pick<Piece, "status">): JSX.Element {
  return (
    <Badge
      variant="secondary"
      className={cn(
        "h-6 flex-none px-2 text-xs font-normal",
        status === "draft"
          ? "bg-(--ink-600) text-(--ink-200)"
          : status === "failed" || status === "doubtful"
            ? "bg-(--ink-600) text-danger"
            : "bg-success-tint text-success",
      )}
    >
      {STATUS_LABELS[status]}
    </Badge>
  )
}

const MIN_DATED = 2

export function ApprovedParts({ piece }: { readonly piece: Piece }): JSX.Element | null {
  const label = approvedLabel(piece)
  return label === undefined ? null : (
    <span className="flex items-center gap-1 text-xs text-success">
      <CheckIcon aria-hidden="true" strokeWidth={2} className="size-3 flex-none" />
      {label}
    </span>
  )
}

type PieceAction = (piece: Piece) => Promise<string | undefined>

const PENDING: readonly Piece["status"][] = ["draft", "failed", "approved"]

function pieceMeta({ media, network, text, hashtags }: Piece): string {
  const [file] = media
  if (file !== undefined) {
    return [...(media.length > 1 ? [`${media.length} diapositivas`] : []), mediaSize(file)].join(
      " · ",
    )
  }
  const length = [text, hashtags.join(" ")].filter((part) => part !== "").join("\n\n").length
  return `${length} / ${CAPTION_LIMITS[network]} caracteres`
}

function PieceCard({
  piece,
  unsaved,
  working,
  onOpen,
  onApprove,
  onApproveText,
  onCreateVisual,
}: {
  readonly piece: Piece
  readonly unsaved: boolean
  readonly working: boolean
  readonly onOpen: () => void
  readonly onApprove: PieceAction | undefined
  readonly onApproveText: PieceAction | undefined
  readonly onCreateVisual: PieceAction | undefined
}): JSX.Element {
  const hasMedia = piece.media.length > 0
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const unfinished = lacksMedia(piece)
  const blocked = working || unsaved || !PENDING.includes(piece.status)
  const actions = [
    {
      label: approvalLabel(piece),
      perform: unfinished ? onApproveText : onApprove,
      primary: unfinished,
    },
    {
      label: unfinished ? createVisualLabel(piece) : undefined,
      perform: onCreateVisual,
      primary: false,
    },
  ].flatMap(({ label, perform, primary }) =>
    blocked || label === undefined || perform === undefined ? [] : [{ label, perform, primary }],
  )
  const run = async (label: string, perform: PieceAction): Promise<void> => {
    setBusy(label)
    setError(await perform(piece))
    setBusy(undefined)
  }
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-line-1 bg-surface-card">
      <button
        type="button"
        data-slot-name="live-lote-piece"
        onClick={onOpen}
        className="flex w-full flex-1 cursor-pointer flex-col text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {hasMedia ? (
          <PieceMediaFrame piece={piece} still className="h-60 border-b border-line-1 py-10" />
        ) : null}
        <span className="flex w-full flex-1 flex-col gap-3 p-3">
          <span className="flex w-full flex-wrap items-center gap-2">
            <NetworkTile network={piece.network} size={20} glyph={13} radius={6} />
            <span className="flex-1 text-sm font-medium whitespace-nowrap text-(--ink-100)">
              {pieceName(piece)}
            </span>
            <StatusBadge status={piece.status} />
          </span>
          <span
            className={cn(
              "text-sm whitespace-pre-line",
              hasMedia ? "line-clamp-3 text-(--ink-200)" : "line-clamp-7 text-(--ink-150)",
            )}
          >
            {piece.text}
          </span>
          {hasMedia || piece.hashtags.length === 0 ? null : (
            <span className="flex flex-wrap gap-1">
              {piece.hashtags.map((tag) => (
                <span
                  key={tag}
                  className="max-w-full truncate rounded-full bg-info-tint px-2 py-1 text-xs text-info-soft"
                >
                  {tag}
                </span>
              ))}
            </span>
          )}
          <span className="mt-auto flex flex-col gap-2">
            <span className="flex min-h-8 items-center gap-2 rounded-lg bg-surface-selected px-2 py-1 text-sm text-(--ink-150)">
              <CalendarIcon
                aria-hidden="true"
                strokeWidth={1.7}
                className="size-4 flex-none text-(--ink-200)"
              />
              {dateLabel(piece.schedule)}
            </span>
            <span className="flex flex-wrap items-center justify-between gap-1 text-xs text-(--ink-250)">
              <span className="font-mono">{pieceMeta(piece)}</span>
              {hasMedia ? null : (
                <span>
                  {working && unfinished && piece.status === "draft"
                    ? preparingLabel(piece)
                    : mediaLabel(piece)}
                </span>
              )}
            </span>
            <ApprovedParts piece={piece} />
            {unsaved ? <span className="text-xs text-warning">Cambios sin guardar</span> : null}
          </span>
        </span>
      </button>
      {actions.length === 0 ? null : (
        <div className="flex flex-col gap-2 px-3 pb-3">
          <div className="flex flex-wrap gap-2">
            {actions.map(({ label, perform, primary }) => (
              <Button
                key={label}
                type="button"
                variant={primary ? "default" : "outline"}
                size="sm"
                disabled={busy !== undefined}
                aria-label={`${label} ${pieceName(piece)}`}
                onClick={() => void run(label, perform)}
                className="flex-1"
              >
                {busy === label ? (unfinished ? "Enviando…" : "Guardando…") : label}
              </Button>
            ))}
          </div>
          {error === undefined ? null : (
            <p role="alert" className="m-0 text-sm text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export interface LiveLoteCardViewProps {
  readonly lote: LiveLote
  readonly isUnsaved?: (pieceId: string) => boolean
  readonly working?: boolean
  readonly onOpen: (pieceId?: string) => void
  readonly onApprove?: PieceAction
  readonly onApproveText?: PieceAction
  readonly onCreateVisual?: PieceAction
}

export function LiveLoteCardView({
  lote,
  isUnsaved = () => false,
  working = false,
  onOpen,
  onApprove,
  onApproveText,
  onCreateVisual,
}: LiveLoteCardViewProps): JSX.Element {
  const { clients } = useClients()
  const hidden = lote.pieces.length - CARD_PIECES
  const drafts = calendarEvents(
    lote.pieces.filter(({ id, status }) => status === "draft" && !isUnsaved(id)),
    clients,
  )
  return (
    <section
      aria-label={loteTitle(lote)}
      data-slot-name="live-lote-card"
      className="overflow-hidden rounded-2xl border border-line-2 bg-surface-block"
    >
      <LoteBlockHeader
        icon={LayersIcon}
        title={loteTitle(lote)}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {working || onApprove === undefined ? null : (
              <ApproveDrafts
                drafts={drafts}
                trigger="Aprobar todas"
                confirm="Aprobar"
                onApprove={(ready) => approveDrafts(ready, ({ piece }) => onApprove(piece))}
              />
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpen(lote.pieces[0]?.id)}
            >
              Revisar en lote
            </Button>
          </div>
        }
      >
        {loteSummary(lote)}
      </LoteBlockHeader>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(256px,1fr))] gap-3 p-3">
        {lote.pieces.slice(0, CARD_PIECES).map((piece) => (
          <PieceCard
            key={piece.id}
            piece={piece}
            unsaved={isUnsaved(piece.id)}
            working={working}
            onOpen={() => onOpen(piece.id)}
            onApprove={onApprove}
            onApproveText={onApproveText}
            onCreateVisual={onCreateVisual}
          />
        ))}
        {hidden > 0 ? (
          <span className="self-center text-xs text-(--ink-250)">{`Y ${hidden} más en el lote`}</span>
        ) : null}
      </div>
    </section>
  )
}

export function LiveLoteCard({ lote }: { readonly lote: LiveLote }): JSX.Element {
  const { open } = useLote()
  const { edits } = usePieceDrafts()
  const { setView } = useActiveView()
  const { change } = useLotes()
  const { activeConversationId } = useActiveConversation()
  const agent = useAgentRequest(liveThreadId(activeConversationId))
  const today = useToday()
  const dated = datedPieces(lote.pieces)
  const sendVisual = (piece: Piece): Promise<string | undefined> =>
    agent.send(visualPrompt(piece, positionName(lote.pieces, piece)))
  return (
    <div className="flex flex-col gap-3">
      <LiveLoteCardView
        lote={lote}
        isUnsaved={(id) => edits[id] !== undefined}
        working={agent.running}
        onOpen={open}
        onApprove={(piece) => markApproved(change, piece)}
        onApproveText={(piece) => approveTextAndRequest(change, piece, sendVisual)}
        onCreateVisual={(piece) => requestPieceFix(change, piece, sendVisual)}
      />
      {dated.length < MIN_DATED ? null : (
        <LoteCalendar
          pieces={dated}
          today={today}
          onOpen={open}
          onOpenCalendar={() => setView("contenido")}
        />
      )}
    </div>
  )
}
