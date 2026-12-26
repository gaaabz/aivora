import {
  type Piece,
  type PieceFormat,
  type PieceSchedule,
  type PieceStatus,
  SAVE_LOTE_TOOL,
  type SessionThreadSummary,
  type TurnItem,
} from "@aivora/contracts"

import type { LiveLote } from "@/lotes/thread-lotes"
import type { ProviderRow } from "./model/rows"
import { NETWORK_NAMES } from "./network-tile"
import type { ProviderState } from "./provider-state"

export const FORMAT_NAMES: Readonly<Record<PieceFormat, string>> = {
  post: "Publicación",
  carousel: "Carrusel",
  story: "Historia",
  video: "Vídeo",
}

export const STATUS_LABELS: Readonly<Record<PieceStatus, string>> = {
  draft: "Borrador",
  approved: "Aprobada",
  scheduled: "Programada",
  scheduled_in_meta: "Programada en Meta",
  published: "Publicada",
  failed: "Fallida",
  doubtful: "Por comprobar",
}

const DAY_FORMAT = new Intl.DateTimeFormat("es", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
})

export function toolCallsDone(items: readonly TurnItem[]): number {
  return items.filter((item) => item.type === "dynamic_tool" && item.completedAt !== null).length
}

export function lotesChangeKey(
  threadId: string,
  { items }: Pick<ProviderState, "items">,
  threads: readonly SessionThreadSummary[] = [],
): string {
  return [
    `${threadId}:${toolCallsDone(items)}`,
    ...threads.map(({ id, status, updatedAt }) => `${id}:${status}:${updatedAt}`),
  ].join("|")
}

export function pieceName({ network, format }: Piece): string {
  return `${NETWORK_NAMES[network]} · ${FORMAT_NAMES[format]}`
}

export function positionName(pieces: readonly Piece[], piece: Piece): string {
  return `Pieza ${pieces.indexOf(piece) + 1} (${pieceName(piece)})`
}

export function shownLote(
  lotes: readonly LiveLote[],
  selectedId: string | null,
): { readonly lote: LiveLote; readonly piece: Piece | undefined } | undefined {
  for (const lote of lotes) {
    const piece = lote.pieces.find((candidate) => candidate.id === selectedId)
    if (piece !== undefined) return { lote, piece }
  }
  const lote = lotes.at(-1)
  return lote === undefined ? undefined : { lote, piece: lote.pieces[0] }
}

export function loteTitle({ pieces }: LiveLote): string {
  return `Lote de ${pieces.length} ${pieces.length === 1 ? "pieza" : "piezas"}`
}

export function loteSummary({ pieces }: LiveLote): string {
  const counts = new Map<PieceStatus, number>()
  for (const { status } of pieces) counts.set(status, (counts.get(status) ?? 0) + 1)
  return [...counts]
    .map(([status, count]) => `${count} ${STATUS_LABELS[status].toLowerCase()}`)
    .join(" · ")
}

export function dateLabel(schedule: PieceSchedule | undefined): string {
  if (schedule === undefined) return "Sin fecha"
  const day = DAY_FORMAT.format(new Date(`${schedule.date}T00:00:00Z`))
  return `${day} · ${schedule.time} (${schedule.timeZone})`
}

export function mediaLabel({ format, media }: Piece): string {
  if (media.length === 0) return format === "video" ? "Sin vídeo todavía" : "Sin imagen todavía"
  return media.length === 1 ? "1 archivo guardado" : `${media.length} archivos guardados`
}

export function preparingLabel({ format }: Piece): string {
  return format === "video" ? "Preparando el vídeo…" : "Preparando la imagen…"
}

function savedIn(items: readonly TurnItem[], loteId: string): string | undefined {
  return items.find(
    (item) =>
      item.type === "dynamic_tool" &&
      item.name.endsWith(SAVE_LOTE_TOOL) &&
      item.output !== undefined &&
      JSON.stringify(item.output).includes(loteId),
  )?.id
}

export function withLoteRows(
  rows: readonly ProviderRow[],
  items: readonly TurnItem[],
  lotes: readonly LiveLote[],
): readonly ProviderRow[] {
  if (lotes.length === 0) return rows
  const older: ProviderRow[] = []
  const after = new Map<ProviderRow, ProviderRow[]>()
  for (const lote of lotes) {
    const card: ProviderRow = { kind: "provider-lote", id: `lote:${lote.id}`, lote }
    const itemId = savedIn(items, lote.id)
    const group = rows.find(
      (row) =>
        row.kind === "provider-work-group" && row.entries.some((entry) => entry.id === itemId),
    )
    if (group === undefined) older.push(card)
    else after.set(group, [...(after.get(group) ?? []), card])
  }
  return [...older, ...rows.flatMap((row) => [row, ...(after.get(row) ?? [])])]
}
