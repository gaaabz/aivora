import { CLIENT_LIMITS, type Client } from "./client.ts"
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
import { parsePageName } from "./meta-page.ts"

export const PUBLICATION_LIMITS = {
  captionLength: 4096,
  steps: 200,
  stepLength: 200,
} as const

export const PUBLICATION_PAGE = { width: 1280, height: 800 } as const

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

const PUBLICATION_NEEDS = [
  "sign_in",
  "captcha",
  "choose_page",
  "read_page",
  "confirm_page",
] as const

export interface PublicationRequest {
  readonly need: (typeof PUBLICATION_NEEDS)[number]
  readonly problem?: string
  readonly pageName?: string
  readonly sharedWith?: readonly string[]
}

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
  readonly request?: PublicationRequest
  readonly relink?: true
}

export type PublicationCommand =
  | {
      readonly kind: "start"
      readonly pieceId: string
      readonly revision: number
      readonly mode: PublicationMode
      readonly relink?: true
    }
  | { readonly kind: "stop"; readonly id: string }
  | { readonly kind: "use_page"; readonly id: string; readonly name?: string }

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

export type ClientAccounts = Pick<Client, "facebookAccount" | "instagramAccount" | "metaPageName">

export function publicationAccount(
  network: Publication["network"],
  client: ClientAccounts | undefined,
): string | undefined {
  return network === "facebook"
    ? (client?.metaPageName ?? client?.facebookAccount)
    : client?.instagramAccount
}

export function publicationProblem(
  piece: Piece,
  client: ClientAccounts | undefined,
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
  if (client === undefined) return "No se encontró el cliente de esta pieza."
  return network === "instagram" && client.instagramAccount === undefined
    ? "Falta la cuenta de Instagram de este cliente. Escríbela en Ajustes › Clientes."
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
  const { kind, id, pieceId, revision, mode, relink } = input
  if (kind === "stop") return isMediaId(id) ? { ok: true, value: { kind, id } } : invalid
  if (kind === "use_page") {
    const name = input.name === undefined ? undefined : parsePageName(input.name)
    if (!isMediaId(id) || (input.name !== undefined && name === undefined)) return invalid
    return { ok: true, value: { kind, id, ...(name === undefined ? {} : { name }) } }
  }
  return kind === "start" && isMediaId(pieceId) && isRevision(revision) && isMode(mode)
    ? {
        ok: true,
        value: { kind, pieceId, revision, mode, ...(relink === true ? { relink } : {}) },
      }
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

function parseRequest(input: unknown): PublicationRequest | undefined {
  if (!isRecord(input)) return undefined
  const { problem, sharedWith } = input
  const need = PUBLICATION_NEEDS.find((candidate) => candidate === input.need)
  const pageName = input.pageName === undefined ? undefined : parsePageName(input.pageName)
  if (need === undefined || (input.pageName !== undefined && pageName === undefined)) {
    return undefined
  }
  if (problem !== undefined && !isText(problem, LOTE_LIMITS.failureLength)) return undefined
  const shared =
    sharedWith === undefined ||
    (Array.isArray(sharedWith) &&
      sharedWith.every((name) => isText(name, CLIENT_LIMITS.nameLength)))
  if (!shared) return undefined
  return {
    need,
    ...(problem === undefined ? {} : { problem }),
    ...(pageName === undefined ? {} : { pageName }),
    ...(sharedWith === undefined ? {} : { sharedWith }),
  }
}

function parsePublication(input: unknown): Publication | undefined {
  if (!isRecord(input)) return undefined
  const { id, pieceId, clientId, revision, network, mode, account, startedAt, endedAt, reason } =
    input
  const status = PUBLICATION_STATUSES.find((candidate) => candidate === input.status)
  const steps = parseSteps(input.steps)
  const evidence = input.evidence === undefined ? undefined : parseEvidence(input.evidence)
  const request = input.request === undefined ? undefined : parseRequest(input.request)
  if (input.request !== undefined && request === undefined) return undefined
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
    ...(request === undefined ? {} : { request }),
    ...(input.relink === true ? { relink: true } : {}),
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
