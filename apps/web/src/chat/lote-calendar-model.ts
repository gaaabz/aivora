import type { Piece, PieceNetwork, PieceSchedule } from "@aivora/contracts"

import { periodLabel, shortDate, weekStart } from "@/calendar/calendar-model"
import { dateFromKey, dateKey } from "@/calendar/today"

export type DatedPiece = Piece & { readonly schedule: PieceSchedule }

export function datedPieces(pieces: readonly Piece[]): readonly DatedPiece[] {
  return pieces
    .filter((piece): piece is DatedPiece => piece.schedule !== undefined)
    .sort((a, b) =>
      `${a.schedule.date} ${a.schedule.time}`.localeCompare(
        `${b.schedule.date} ${b.schedule.time}`,
      ),
    )
}

export function calendarDays(pieces: readonly DatedPiece[]): readonly Date[] {
  const weeks = new Map(
    pieces.map(({ schedule }) => {
      const start = weekStart(dateFromKey(schedule.date))
      return [dateKey(start), start]
    }),
  )
  return [...weeks.values()].flatMap((start) =>
    Array.from(
      { length: 7 },
      (_, offset) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset),
    ),
  )
}

export function calendarTitle(pieces: readonly DatedPiece[]): string {
  const first = pieces[0]
  const last = pieces.at(-1)
  if (first === undefined || last === undefined) return ""
  const [from, to] = [dateFromKey(first.schedule.date), dateFromKey(last.schedule.date)]
  const start = periodLabel("month", from)
  const period =
    start === periodLabel("month", to) ? start : `${shortDate(from)} – ${shortDate(to)}`
  return `${period} · ${pieces.length} publicaciones`
}

export function networkCounts(
  pieces: readonly Piece[],
): readonly (readonly [PieceNetwork, number])[] {
  const counts = new Map<PieceNetwork, number>()
  for (const { network } of pieces) counts.set(network, (counts.get(network) ?? 0) + 1)
  return [...counts]
}
