import {
  type FileSource,
  type ImportedFile,
  isEditableStatus,
  type LibraryFile,
  type Lote,
  type Piece,
  type PieceFormat,
  type PieceMediaFile,
  withMediaVersion,
} from "@aivora/contracts"

import { passesClientFilter } from "@/clients/client-choice"
import type { ChangeLote } from "@/lotes/lotes-store"
import { pieceContent } from "@/lotes/piece-actions"

export interface LibraryUse {
  readonly piece: Piece
  readonly current: boolean
}

export interface LibraryItem {
  readonly key: string
  readonly clientId: string
  readonly file: LibraryFile
  readonly loteId?: string
  readonly imported?: ImportedFile
  readonly uses: readonly LibraryUse[]
}

export type TypeFilter = "all" | LibraryFile["type"]

export const TYPE_FILTERS: readonly { readonly id: TypeFilter; readonly label: string }[] = [
  { id: "all", label: "Todo" },
  { id: "image", label: "Imágenes" },
  { id: "video", label: "Vídeos" },
  { id: "audio", label: "Audios" },
]

export function libraryItems(
  pieces: readonly Piece[],
  imports: readonly ImportedFile[] = [],
): readonly LibraryItem[] {
  const items = new Map<string, LibraryItem>()
  for (const imported of imports.toReversed()) {
    const { clientId, file } = imported
    const key = `${clientId}/${file.id}`
    items.set(key, { key, clientId, file, imported, uses: [] })
  }
  for (const piece of pieces.toReversed()) {
    for (const { versions = [], ...shown } of piece.media) {
      for (const file of [shown, ...versions]) {
        const key = `${piece.clientId}/${file.id}`
        const known = items.get(key)
        const use = { piece, current: file === shown }
        items.set(
          key,
          known === undefined
            ? {
                key,
                clientId: piece.clientId,
                file,
                loteId: file.loteId ?? piece.loteId,
                uses: [use],
              }
            : { ...known, uses: [...known.uses, use] },
        )
      }
    }
  }
  return [...items.values()]
}

export function filterItems(
  items: readonly LibraryItem[],
  clientFilter: string,
  type: TypeFilter,
): readonly LibraryItem[] {
  return items.filter(
    ({ clientId, file }) =>
      passesClientFilter(clientFilter, clientId) && (type === "all" || file.type === type),
  )
}

export function originThreadId(item: LibraryItem, lotes: readonly Lote[]): string | undefined {
  return lotes.find(({ id }) => id === item.loteId)?.threadId
}

export function typeLabel({ type }: LibraryFile): string {
  if (type === "audio") return "Audio"
  return type === "image" ? "Imagen" : "Vídeo"
}

export function sourcesLabel(sources: readonly FileSource[]): string {
  const names = sources.map(({ name }) => `«${name}»`)
  return `Hecho a partir de ${new Intl.ListFormat("es").format(names)}.`
}

export function importedLabel({
  file: { type },
  from,
  recreates,
  madeWithAi,
  web,
}: ImportedFile): string {
  if (madeWithAi) return "Creada con IA"
  if (web !== undefined) return "De internet"
  if (from !== undefined) return "Editado"
  if (recreates !== undefined) return "Recreación"
  return type === "image" ? "Importada" : "Importado"
}

export function itemTitle({ imported, uses }: LibraryItem): string {
  const piece = uses[0]?.piece
  return imported?.name ?? (piece === undefined ? "Sin texto" : pieceTitle(piece))
}

export function durationLabel(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export function pieceTitle({ text }: Pick<Piece, "text">): string {
  return text.trim().split("\n")[0]?.trim() || "Sin texto"
}

function fitsFormat({ type, width, height }: PieceMediaFile, format: PieceFormat): boolean {
  if (type === "video" || format === "video") return type === "video" && format === "video"
  return (width * 16 === height * 9) === (format === "story")
}

export function piecesFor(
  { clientId, file }: LibraryItem,
  pieces: readonly Piece[],
): readonly Piece[] {
  if (file.type === "audio") return []
  return pieces.filter(
    (piece) =>
      piece.clientId === clientId &&
      isEditableStatus(piece.status) &&
      fitsFormat(file, piece.format) &&
      !piece.media.some(({ id }) => id === file.id),
  )
}

export async function placeInPiece(
  change: ChangeLote,
  piece: Piece,
  file: PieceMediaFile,
): Promise<string | undefined> {
  const { format, media } = piece
  const earlier = media.findIndex(({ versions = [] }) => versions.some(({ id }) => id === file.id))
  const slot = earlier === -1 && format !== "carousel" && media.length > 0 ? 0 : earlier
  const outcome = await change({
    kind: "edit",
    pieceId: piece.id,
    revision: piece.revision,
    content: {
      ...pieceContent(piece),
      media: slot === -1 ? [...media, file] : withMediaVersion(media, slot, file),
    },
  })
  return outcome.ok ? undefined : outcome.refusal.message
}
