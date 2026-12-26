import type { Piece, PieceContent, PieceSchedule } from "@aivora/contracts"
import { LOTE_LIMITS } from "@aivora/contracts"

import { localTimeZone } from "@/calendario/today"

import type { ChangeLote } from "./lotes-store"
import { pieceContent, scheduleProblem } from "./piece-actions"

export interface PieceFields {
  readonly text: string
  readonly hashtags: readonly string[]
  readonly tag: string
  readonly date: string
  readonly time: string
}

export interface PieceDraft extends Partial<PieceFields> {
  readonly revision: number
}

const FIELDS = ["text", "hashtags", "tag", "date", "time"] as const

export function pieceFields(piece: Piece, draft?: PieceDraft): PieceFields {
  return {
    text: draft?.text ?? piece.text,
    hashtags: draft?.hashtags ?? piece.hashtags,
    tag: draft?.tag ?? "",
    date: draft?.date ?? piece.schedule?.date ?? "",
    time: draft?.time ?? piece.schedule?.time ?? "",
  }
}

function changedFields(from: PieceFields, to: PieceFields): Partial<PieceFields> {
  return Object.fromEntries(
    FIELDS.filter((field) => String(from[field]) !== String(to[field])).map((field) => [
      field,
      to[field],
    ]),
  ) as Partial<PieceFields>
}

export function editDraft(
  piece: Piece,
  draft: PieceDraft | undefined,
  fields: Partial<PieceFields>,
): PieceDraft | undefined {
  const changed = changedFields(pieceFields(piece), { ...pieceFields(piece, draft), ...fields })
  return Object.keys(changed).length === 0
    ? undefined
    : { revision: draft?.revision ?? piece.revision, ...changed }
}

export function isOutdated(piece: Piece, draft: PieceDraft | undefined): boolean {
  return draft !== undefined && draft.revision !== piece.revision
}

export function keepDraft(piece: Piece, draft: PieceDraft): PieceDraft | undefined {
  return editDraft(piece, { ...draft, revision: piece.revision }, {})
}

export function normalizeTag(draft: string): string | null {
  const value = draft.trim().replace(/[\s,]+/g, "")
  if (value === "" || value === "#") return null
  return value.startsWith("#") ? value : `#${value}`
}

export function addTag(tags: readonly string[], draft: string): readonly string[] {
  const tag = normalizeTag(draft)
  if (tag === null || tags.some((current) => current.toLowerCase() === tag.toLowerCase())) {
    return tags
  }
  return [...tags, tag]
}

const SUGGESTED_TAGS = 6

export function suggestedTags(
  pieces: readonly Piece[],
  { id, clientId }: Piece,
  tags: readonly string[],
): readonly string[] {
  const used = new Set(tags.map((tag) => tag.toLowerCase()))
  const counts = new Map<string, { readonly tag: string; readonly count: number }>()
  for (const piece of pieces) {
    if (piece.clientId !== clientId || piece.id === id) continue
    for (const tag of piece.hashtags) {
      const key = tag.toLowerCase()
      if (used.has(key)) continue
      const known = counts.get(key)
      counts.set(key, { tag: known?.tag ?? tag, count: (known?.count ?? 0) + 1 })
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, SUGGESTED_TAGS)
    .map(({ tag }) => tag)
}

export function pieceTimeZone(piece: Piece): string {
  return piece.schedule?.timeZone ?? localTimeZone()
}

export function draftContent(
  piece: Piece,
  draft: PieceDraft,
): { readonly content: PieceContent } | { readonly problem: string } {
  const { text, hashtags, tag, date, time } = pieceFields(piece, draft)
  const tags = addTag(hashtags, tag)
  if (tags.length > LOTE_LIMITS.hashtags) {
    return { problem: `Una pieza admite ${LOTE_LIMITS.hashtags} hashtags como máximo.` }
  }
  const { schedule: _schedule, ...rest } = pieceContent(piece)
  const content = { ...rest, text, hashtags: tags }
  if (date === "" && time === "") return { content }
  if (date === "") return { problem: "Elige también el día de publicación." }
  if (time === "") return { problem: "Elige también la hora de publicación." }
  const schedule: PieceSchedule = { date, time, timeZone: pieceTimeZone(piece) }
  const problem =
    draft.date === undefined && draft.time === undefined ? undefined : scheduleProblem(schedule)
  return problem === undefined ? { content: { ...content, schedule } } : { problem }
}

export async function saveDraft(
  change: ChangeLote,
  piece: Piece,
  draft: PieceDraft,
): Promise<{ readonly saved: Piece } | { readonly problem: string }> {
  const result = draftContent(piece, draft)
  if ("problem" in result) return result
  const outcome = await change({
    kind: "edit",
    pieceId: piece.id,
    revision: draft.revision,
    content: result.content,
  })
  if (!outcome.ok) return { problem: outcome.refusal.message }
  const saved = outcome.pieces.find((candidate) => candidate.id === piece.id)
  return saved === undefined
    ? { problem: "La respuesta de los lotes no incluye la pieza." }
    : { saved }
}

export function draftAfterSave(
  piece: Piece,
  sent: PieceDraft,
  current: PieceDraft | undefined,
  saved: Piece,
): PieceDraft | undefined {
  return editDraft(
    saved,
    undefined,
    changedFields(pieceFields(piece, sent), pieceFields(piece, current)),
  )
}
