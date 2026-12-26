import type { Client } from "./client.ts"
import {
  isMediaId,
  LOTE_LIMITS,
  lacksMedia,
  type Piece,
  type PieceNetwork,
  type PublicationEvidence,
  parseEvidence,
  scheduleInstant,
} from "./lote.ts"

export const PUBLICATION_LIMITS = {
  captionLength: 4096,
  steps: 200,
  stepLength: 200,
} as const

const PUBLICATION_STATUSES = [
  "running",
  "published",
  "scheduled_in_meta",
  "failed",
  "doubtful",
  "stopped",
] as const

export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number]
export type PublicationMode = "now" | "schedule"

export interface PublicationStep {
  readonly at: string
  readonly text: string
}

export interface Publication {
  readonly id: string
  readonly pieceId: string
  readonly clientId: string
  readonly revision: number
  readonly network: Extract<PieceNetwork, "facebook" | "instagram">
  readonly mode: PublicationMode
  readonly account: string
  readonly status: PublicationStatus
  readonly startedAt: string
  readonly endedAt?: string
  readonly steps: readonly PublicationStep[]
  readonly reason?: string
  readonly evidence?: PublicationEvidence
}

export type PublicationCommand =
  | {
      readonly kind: "start"
      readonly pieceId: string
      readonly revision: number
      readonly mode: PublicationMode
    }
  | { readonly kind: "stop"; readonly id: string }

export type PublicationParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

export const PUBLICATIONS_BACKEND_REFUSALS = [
  "malformed_request",
  "unknown_piece",
  "unknown_publication",
  "stale_revision",
  "not_publishable",
  "already_running",
  "publications_failed",
] as const

export type PublicationsRefusalCode =
  | (typeof PUBLICATIONS_BACKEND_REFUSALS)[number]
  | "backend_unreachable"
  | "no_backend"

export type PublicationsOutcome =
  | { readonly ok: true; readonly publications: readonly Publication[] }
  | {
      readonly ok: false
      readonly refusal: { readonly code: PublicationsRefusalCode; readonly message: string }
    }

export interface PublicationsBridge {
  listPublications(): Promise<PublicationsOutcome>
  changePublication(command: PublicationCommand): Promise<PublicationsOutcome>
}

export function publicationMode(
  { schedule }: Pick<Piece, "schedule">,
  now: number,
): PublicationMode {
  const instant = schedule === undefined ? undefined : scheduleInstant(schedule)
  return instant !== undefined && instant > now ? "schedule" : "now"
}

export function publicationProblem(
  piece: Piece,
  client: Pick<Client, "facebookAccount" | "instagramAccount"> | undefined,
): string | undefined {
  const { network, format, status, media, text, hashtags } = piece
  if (network !== "facebook" && network !== "instagram") {
    return "Aivora solo publica en Facebook e Instagram."
  }
  if (format === "story") return "Aivora todavía no publica historias."
  if (status !== "scheduled") return "Solo se publica una pieza aprobada y programada."
  if (lacksMedia(piece)) return "A esta pieza le faltan sus archivos."
  const caption = pieceCaption({ text, hashtags })
  if (caption === "" && media.length === 0) return "Esta pieza está vacía."
  if (caption.length > PUBLICATION_LIMITS.captionLength) {
    return `El texto pasa de ${PUBLICATION_LIMITS.captionLength} caracteres, el máximo que Aivora escribe en Meta.`
  }
  const account = network === "facebook" ? client?.facebookAccount : client?.instagramAccount
  return account === undefined
    ? `Falta la cuenta de ${network === "facebook" ? "Facebook" : "Instagram"} de este cliente. Escríbela en Ajustes › Clientes.`
    : undefined
}

export function pieceCaption({ text, hashtags }: Pick<Piece, "text" | "hashtags">): string {
  return [text, hashtags.join(" ")].filter((part) => part !== "").join("\n\n")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1
}

function isMode(value: unknown): value is PublicationMode {
  return value === "now" || value === "schedule"
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value))
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value !== "" && value.length <= max
}

export function parsePublicationCommand(
  input: unknown,
): PublicationParseResult<PublicationCommand> {
  const invalid = { ok: false, error: "La orden de publicación no es válida." } as const
  if (!isRecord(input)) return invalid
  const { kind, id, pieceId, revision, mode } = input
  if (kind === "stop") return isMediaId(id) ? { ok: true, value: { kind, id } } : invalid
  return kind === "start" && isMediaId(pieceId) && isRevision(revision) && isMode(mode)
    ? { ok: true, value: { kind, pieceId, revision, mode } }
    : invalid
}

function parseSteps(input: unknown): readonly PublicationStep[] | undefined {
  if (!Array.isArray(input) || input.length > PUBLICATION_LIMITS.steps) return undefined
  const steps: PublicationStep[] = []
  for (const entry of input) {
    if (!isRecord(entry)) return undefined
    const { at, text } = entry
    if (!isDate(at) || !isText(text, PUBLICATION_LIMITS.stepLength)) return undefined
    steps.push({ at, text })
  }
  return steps
}

function parsePublication(input: unknown): Publication | undefined {
  if (!isRecord(input)) return undefined
  const { id, pieceId, clientId, revision, network, mode, account, startedAt, endedAt, reason } =
    input
  const status = PUBLICATION_STATUSES.find((candidate) => candidate === input.status)
  const steps = parseSteps(input.steps)
  const evidence = input.evidence === undefined ? undefined : parseEvidence(input.evidence)
  if (!isMediaId(id) || !isMediaId(pieceId) || !isMediaId(clientId)) return undefined
  if (!isRevision(revision) || !isMode(mode) || !isDate(startedAt)) return undefined
  if (network !== "facebook" && network !== "instagram") return undefined
  if (status === undefined || steps === undefined || evidence?.ok === false) return undefined
  if (!isText(account, LOTE_LIMITS.failureLength)) return undefined
  if (endedAt !== undefined && !isDate(endedAt)) return undefined
  if (reason !== undefined && !isText(reason, LOTE_LIMITS.failureLength)) return undefined
  return {
    id,
    pieceId,
    clientId,
    revision,
    network,
    mode,
    account,
    status,
    startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
    steps,
    ...(reason === undefined ? {} : { reason }),
    ...(evidence === undefined ? {} : { evidence: evidence.value }),
  }
}

export function parsePublications(input: unknown): PublicationParseResult<readonly Publication[]> {
  const invalid = { ok: false, error: "La lista de publicaciones no es válida." } as const
  if (!Array.isArray(input)) return invalid
  const publications: Publication[] = []
  for (const entry of input) {
    const publication = parsePublication(entry)
    if (publication === undefined) return invalid
    publications.push(publication)
  }
  return { ok: true, value: publications }
}
