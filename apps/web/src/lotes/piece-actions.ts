import {
  isEditableStatus,
  lacksMedia,
  MISSING_MEDIA_MESSAGE,
  type PersonLoteCommand,
  type Piece,
  type PieceContent,
  type PieceSchedule,
  scheduleInstant,
} from "@aivora/contracts"

import type { ChangeLote } from "./lotes-store"

type Step = (piece: Piece) => PersonLoteCommand

const approveStep: Step = ({ id, revision }) => ({ kind: "approve", pieceId: id, revision })

function scheduleStep(schedule: PieceSchedule): Step {
  return ({ id, revision }) => ({ kind: "schedule", pieceId: id, revision, schedule })
}

export function pieceContent({
  network,
  format,
  text,
  hashtags,
  media,
  schedule,
}: Piece): PieceContent {
  return { network, format, text, hashtags, media, ...(schedule === undefined ? {} : { schedule }) }
}

function dateStep(schedule: PieceSchedule): Step {
  return (piece) => ({
    kind: "edit",
    pieceId: piece.id,
    revision: piece.revision,
    content: { ...pieceContent(piece), schedule },
  })
}

export function scheduleProblem(schedule: PieceSchedule): string | undefined {
  const instant = scheduleInstant(schedule)
  if (instant === undefined) {
    return "Esa hora no existe en la zona horaria de la pieza por el cambio de hora."
  }
  return instant <= Date.now() ? "La fecha debe estar en el futuro." : undefined
}

async function run(
  change: ChangeLote,
  piece: Piece,
  steps: readonly Step[],
): Promise<string | undefined> {
  let current = piece
  for (const step of steps) {
    const outcome = await change(step(current))
    if (!outcome.ok) {
      const { message } = outcome.refusal
      return current === piece
        ? message
        : `El cambio quedó a medias: revisa el estado de la pieza. ${message}`
    }
    const saved = outcome.pieces.find((candidate) => candidate.id === piece.id)
    if (saved === undefined) return "La respuesta de los lotes no incluye la pieza."
    current = saved
  }
  return undefined
}

export async function approvePiece(change: ChangeLote, piece: Piece): Promise<string | undefined> {
  const { schedule } = piece
  if (schedule === undefined) return run(change, piece, [approveStep])
  return (
    scheduleProblem(schedule) ??
    run(change, piece, [
      ...(piece.status === "approved" ? [] : [approveStep]),
      scheduleStep(schedule),
    ])
  )
}

export function reschedules({ status }: Pick<Piece, "status">): boolean {
  return status === "approved" || status === "scheduled"
}

export async function reschedulePiece(
  change: ChangeLote,
  piece: Piece,
  schedule: PieceSchedule,
): Promise<string | undefined> {
  const problem = scheduleProblem(schedule)
  if (problem !== undefined) return problem
  if (reschedules(piece) && lacksMedia(piece)) return MISSING_MEDIA_MESSAGE
  if (piece.status === "approved") return run(change, piece, [scheduleStep(schedule)])
  if (piece.status === "scheduled") {
    return run(change, piece, [dateStep(schedule), approveStep, scheduleStep(schedule)])
  }
  return run(change, piece, [dateStep(schedule)])
}

export function markApproved(change: ChangeLote, piece: Piece): Promise<string | undefined> {
  return run(change, piece, [approveStep])
}

function unschedulable(piece: Piece): string | undefined {
  const { status, schedule } = piece
  if (lacksMedia(piece)) return MISSING_MEDIA_MESSAGE
  if (status === "draft") return "Falta aprobarla."
  if (status === "failed") return "Falló al publicarse: hay que confirmarla antes de programarla."
  return schedule === undefined ? "No tiene fecha." : scheduleProblem(schedule)
}

export async function scheduleApproved(
  change: ChangeLote,
  piece: Piece,
): Promise<string | undefined> {
  const problem = unschedulable(piece)
  if (problem !== undefined || piece.schedule === undefined) return problem
  return run(change, piece, [scheduleStep(piece.schedule)])
}

export interface PieceReport {
  readonly pieceId: string
  readonly outcome: "scheduled" | "already" | "rejected"
  readonly message: string
}

export async function scheduleLote(
  change: ChangeLote,
  pieces: readonly Piece[],
  isUnsaved: (pieceId: string) => boolean,
): Promise<readonly PieceReport[]> {
  const reports: PieceReport[] = []
  for (const piece of pieces) {
    const { id: pieceId, status } = piece
    if (status === "doubtful") {
      const message = "Falta comprobar en Meta si se publicó."
      reports.push({ pieceId, outcome: "rejected", message })
      continue
    }
    if (status === "scheduled" || !isEditableStatus(status)) {
      const message = status === "published" ? "Ya está publicada." : "Ya estaba programada."
      reports.push({ pieceId, outcome: "already", message })
      continue
    }
    const problem = isUnsaved(pieceId)
      ? "Tiene cambios sin guardar."
      : await scheduleApproved(change, piece)
    reports.push(
      problem === undefined
        ? { pieceId, outcome: "scheduled", message: "Programada." }
        : { pieceId, outcome: "rejected", message: problem },
    )
  }
  return reports
}

type SendPiece = (piece: Piece) => Promise<string | undefined>

async function changeAndSend(
  change: ChangeLote,
  piece: Piece,
  step: Step,
  send: SendPiece,
  unsent: string,
): Promise<string | undefined> {
  const outcome = await change(step(piece))
  if (!outcome.ok) return outcome.refusal.message
  const saved = outcome.pieces.find((candidate) => candidate.id === piece.id)
  if (saved === undefined) return "La respuesta de los lotes no incluye la pieza."
  const problem = await send(saved)
  return problem === undefined ? undefined : `${unsent} ${problem}`
}

export async function requestPieceFix(
  change: ChangeLote,
  piece: Piece,
  send: SendPiece,
): Promise<string | undefined> {
  if (piece.status === "draft") return send(piece)
  return changeAndSend(
    change,
    piece,
    ({ id, revision }) => ({
      kind: "edit",
      pieceId: id,
      revision,
      content: pieceContent(piece),
    }),
    send,
    "La pieza volvió a borrador, pero el cambio no se envió.",
  )
}

export function approveTextAndRequest(
  change: ChangeLote,
  piece: Piece,
  send: SendPiece,
): Promise<string | undefined> {
  return changeAndSend(
    change,
    piece,
    ({ id, revision }) => ({ kind: "approve_text", pieceId: id, revision }),
    send,
    "El texto quedó aprobado, pero la petición al agente no se envió.",
  )
}
