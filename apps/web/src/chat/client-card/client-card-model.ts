import {
  type Client,
  isTaskDone,
  type Piece,
  type PieceSchedule,
  type Routine,
  type Task,
} from "@aivora/contracts"

import { nextSlot } from "@/routines/routines-model"
import { byDueDate, dayLabel } from "@/tasks/tasks-model"

const NEXT_PIECES = 3
const NOTES_LENGTH = 300

export interface ClientPieces {
  readonly review: readonly Piece[]
  readonly undated: readonly Piece[]
  readonly next: readonly Piece[]
  readonly failed: readonly Piece[]
}

export interface NextRoutine {
  readonly prompt: string
  readonly time: string
  readonly at: number
}

export interface ClientCardFolder {
  readonly canOpen: boolean
  readonly offered: boolean
  readonly notice: string | undefined
}

export interface ClientCardSources {
  readonly client: Client
  readonly pieces: readonly Piece[]
  readonly tasks: readonly Task[]
  readonly routines: readonly Routine[]
  readonly proposals: number
  readonly lessons: number
  readonly folder?: ClientCardFolder | undefined
  readonly now: number
}

export interface ClientCardData {
  readonly client: Client
  readonly pieces: ClientPieces
  readonly tasks: readonly Task[]
  readonly routine: NextRoutine | undefined
  readonly notes: string
  readonly proposals: number
  readonly lessons: number
  readonly folder?: ClientCardFolder | undefined
}

function momentIn(timeZone: PieceSchedule["timeZone"], now: number): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(now)
}

function momentOf({ schedule }: Piece): string {
  return `${schedule?.date} ${schedule?.time}`
}

function isUpcoming(piece: Piece, now: number): boolean {
  const { status, schedule } = piece
  return (
    (status === "scheduled" || status === "scheduled_in_meta") &&
    schedule !== undefined &&
    momentOf(piece) >= momentIn(schedule.timeZone, now)
  )
}

export function clientPieces(pieces: readonly Piece[], now: number): ClientPieces {
  return {
    review: pieces.filter(({ status }) => status === "draft"),
    undated: pieces.filter(
      ({ status, schedule }) => status === "approved" && schedule === undefined,
    ),
    next: pieces
      .filter((piece) => isUpcoming(piece, now))
      .sort((a, b) => momentOf(a).localeCompare(momentOf(b)))
      .slice(0, NEXT_PIECES),
    failed: pieces.filter(({ status }) => status === "failed" || status === "doubtful"),
  }
}

export function nextRoutine(routines: readonly Routine[], now: number): NextRoutine | undefined {
  return routines
    .flatMap((routine): NextRoutine[] => {
      const at = routine.enabled ? nextSlot(routine, now) : undefined
      return at === undefined ? [] : [{ prompt: routine.prompt, time: routine.time, at }]
    })
    .sort((a, b) => a.at - b.at)[0]
}

export function clientCardData({
  client,
  pieces,
  tasks,
  routines,
  proposals,
  lessons,
  folder,
  now,
}: ClientCardSources): ClientCardData {
  const ofClient = ({ clientId }: { readonly clientId?: string }): boolean => clientId === client.id
  return {
    client,
    pieces: clientPieces(pieces.filter(ofClient), now),
    tasks: tasks.filter((task) => ofClient(task) && !isTaskDone(task)).sort(byDueDate),
    routine: nextRoutine(routines.filter(ofClient), now),
    notes: client.brandNotes.trim().slice(0, NOTES_LENGTH),
    proposals,
    lessons,
    folder,
  }
}

export function whenLabel(day: string, time: string, today: string): string {
  return `${day === today ? "Hoy" : dayLabel(day, today)} · ${time}`
}

export function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}
