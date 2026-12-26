import type { PieceStatus } from "@aivora/contracts"

import type { CalendarEvent } from "../calendar-model"

export type BoardColumnId = "draft" | "scheduled" | "published"

export interface BoardColumn {
  readonly id: BoardColumnId
  readonly label: string
  readonly events: readonly CalendarEvent[]
}

const COLUMN_OF: Readonly<Record<PieceStatus, BoardColumnId>> = {
  draft: "draft",
  failed: "draft",
  approved: "scheduled",
  scheduled: "scheduled",
  scheduled_in_meta: "scheduled",
  doubtful: "scheduled",
  published: "published",
}

const COLUMNS = [
  { id: "draft", label: "Borradores" },
  { id: "scheduled", label: "Programadas" },
  { id: "published", label: "Publicadas" },
] as const

export function boardColumns(events: readonly CalendarEvent[]): readonly BoardColumn[] {
  return COLUMNS.map(({ id, label }) => {
    const own = events.filter(({ status }) => COLUMN_OF[status] === id)
    return { id, label, events: id === "published" ? own.toReversed() : own }
  })
}

export function captionRest({ piece, title }: CalendarEvent): string {
  return piece.text.slice(piece.text.indexOf(title) + title.length).trim()
}
