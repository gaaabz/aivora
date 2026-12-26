import { META_ORIGINS } from "./browser-profile.ts"
import { isSessionThreadId } from "./session-thread.ts"

export const PIECE_NETWORKS = ["instagram", "facebook", "tiktok", "linkedin"] as const
export const PIECE_FORMATS = ["post", "carousel", "story", "video"] as const
export const PIECE_STATUSES = [
  "draft",
  "approved",
  "scheduled",
  "scheduled_in_meta",
  "published",
  "failed",
  "doubtful",
] as const

export const PIECE_PARTS = ["text", "media"] as const

export type PiecePart = (typeof PIECE_PARTS)[number]
export type PieceNetwork = (typeof PIECE_NETWORKS)[number]
export type PieceFormat = (typeof PIECE_FORMATS)[number]
export type PieceStatus = (typeof PIECE_STATUSES)[number]
export type MetaOutcome = Extract<PieceStatus, "published" | "scheduled_in_meta">

export const EDITABLE_STATUSES: readonly PieceStatus[] = [
  "draft",
  "approved",
  "scheduled",
  "failed",
]

export function isEditableStatus(status: PieceStatus): boolean {
  return EDITABLE_STATUSES.includes(status)
}

export const SAVE_LOTE_TOOL = "save_lote"

export type LoteActor = "agent" | "person" | "publisher"

export const MEDIA_FILES = {
  "image/png": { type: "image", extension: "png" },
  "image/jpeg": { type: "image", extension: "jpg" },
  "image/webp": { type: "image", extension: "webp" },
  "video/mp4": { type: "video", extension: "mp4" },
} as const

export type MediaMime = keyof typeof MEDIA_FILES

export const LOTE_LIMITS = {
  pieces: 100,
  textLength: 64_000,
  hashtags: 60,
  hashtagLength: 100,
  media: 20,
  mediaVersions: 50,
  mediaSide: 16_384,
  mediaDurationMs: 4 * 60 * 60 * 1000,
  failureLength: 2000,
  evidenceLength: 300,
  linkLength: 2048,
} as const

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const HASHTAG_PATTERN = /^#[^\s#]+$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/
const DAY_MS = 24 * 60 * 60 * 1000

export interface PieceMediaFile {
  readonly id: string
  readonly type: "image" | "video"
  readonly mime: MediaMime
  readonly width: number
  readonly height: number
  readonly durationMs?: number
  readonly loteId?: string
}

export interface PieceMedia extends PieceMediaFile {
  readonly versions?: readonly PieceMediaFile[]
}

export interface PieceSchedule {
  readonly date: string
  readonly time: string
  readonly timeZone: string
}

export interface PieceContent {
  readonly network: PieceNetwork
  readonly format: PieceFormat
  readonly text: string
  readonly hashtags: readonly string[]
  readonly media: readonly PieceMedia[]
  readonly schedule?: PieceSchedule
}

export const MISSING_MEDIA_MESSAGE =
  "A esta pieza le falta su imagen o su vídeo. Se podrá aprobar completa y programar cuando lo tenga."

export function lacksMedia({
  network,
  format,
  media,
}: Pick<PieceContent, "network" | "format" | "media">): boolean {
  return (
    media.length === 0 && (network === "instagram" || network === "tiktok" || format !== "post")
  )
}

export interface NewPiece extends PieceContent {
  readonly textApproved?: true
}

export interface PublicationEvidence {
  readonly text: string
  readonly link?: string
}

export interface Piece extends PieceContent {
  readonly id: string
  readonly loteId: string
  readonly clientId: string
  readonly revision: number
  readonly status: PieceStatus
  readonly approvedParts?: readonly PiecePart[]
  readonly failure?: string
  readonly evidence?: PublicationEvidence
}

export function approvedPartsOf({
  approvedParts,
  status,
}: Pick<Piece, "approvedParts" | "status">): readonly PiecePart[] {
  return approvedParts ?? (status === "draft" ? [] : PIECE_PARTS)
}

export function pendingParts(piece: Piece): readonly PiecePart[] {
  const approved = approvedPartsOf(piece)
  const pending = PIECE_PARTS.filter((part) => !approved.includes(part))
  if (lacksMedia(piece)) return pending.includes("text") ? PIECE_PARTS : ["media"]
  return pending.filter((part) => part === "text" || piece.media.length > 0)
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function keptApprovals(piece: Piece, next: PieceContent): readonly PiecePart[] {
  if (piece.network !== next.network || piece.format !== next.format) return []
  const same: Readonly<Record<PiecePart, boolean>> = {
    text: piece.text === next.text && sameList(piece.hashtags, next.hashtags),
    media: sameList(
      piece.media.map(({ id }) => id),
      next.media.map(({ id }) => id),
    ),
  }
  return approvedPartsOf(piece).filter((part) => same[part])
}

export interface Lote {
  readonly id: string
  readonly clientId: string
  readonly threadId?: string
}

export interface LotesSnapshot {
  readonly lotes: readonly Lote[]
  readonly pieces: readonly Piece[]
}

interface PieceTarget {
  readonly pieceId: string
  readonly revision: number
}

export type PieceCommand =
  | (PieceTarget & { readonly kind: "edit"; readonly content: PieceContent })
  | (PieceTarget & { readonly kind: "approve" })
  | (PieceTarget & { readonly kind: "approve_text" })
  | (PieceTarget & { readonly kind: "schedule"; readonly schedule: PieceSchedule })
  | (PieceTarget & {
      readonly kind: "publish"
      readonly outcome: MetaOutcome
      readonly evidence: PublicationEvidence
    })
  | (PieceTarget & { readonly kind: "doubt"; readonly failure: string })
  | (PieceTarget & { readonly kind: "resolve"; readonly outcome: MetaOutcome | "failed" })
  | (PieceTarget & { readonly kind: "fail"; readonly failure: string })

export type LoteCommand =
  | {
      readonly kind: "create"
      readonly clientId: string
      readonly threadId?: string
      readonly pieces: readonly NewPiece[]
    }
  | PieceCommand

export type PersonLoteCommand = Exclude<
  LoteCommand,
  { readonly kind: "publish" | "doubt" | "fail" }
>

export interface LoteParseFailure {
  readonly ok: false
  readonly error: string
  readonly field?: string
}

export type LoteParseResult<T> = { readonly ok: true; readonly value: T } | LoteParseFailure

export const LOTES_BACKEND_REFUSALS = [
  "malformed_request",
  "unknown_client",
  "unknown_piece",
  "unknown_media",
  "not_allowed",
  "stale_revision",
  "invalid_transition",
  "invalid_schedule",
  "lotes_failed",
] as const

export type LotesRefusalCode =
  | (typeof LOTES_BACKEND_REFUSALS)[number]
  | "backend_unreachable"
  | "no_backend"

export type LotesOutcome =
  | ({ readonly ok: true } & LotesSnapshot)
  | {
      readonly ok: false
      readonly refusal: { readonly code: LotesRefusalCode; readonly message: string }
    }

export interface LotesBridge {
  listLotes(): Promise<LotesOutcome>
  changeLote(command: PersonLoteCommand): Promise<LotesOutcome>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value)
}

export function isMediaId(value: unknown): value is string {
  return isId(value)
}

function isCount(value: unknown, max: number = Number.MAX_SAFE_INTEGER): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max
}

function accept<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value }
}

function refuse(error: string, field?: string): LoteParseFailure {
  return { ok: false, error, ...(field === undefined ? {} : { field }) }
}

function within(parent: string, { error, field = "" }: LoteParseFailure): LoteParseFailure {
  return refuse(
    error,
    field === "" || field.startsWith("[") ? parent + field : `${parent}.${field}`,
  )
}

function parseList<T>(
  input: unknown,
  max: number,
  error: string,
  parse: (entry: unknown) => LoteParseResult<T>,
): LoteParseResult<readonly T[]> {
  if (!Array.isArray(input) || input.length > max) return refuse(error)
  const values: T[] = []
  for (const [index, entry] of input.entries()) {
    const parsed = parse(entry)
    if (!parsed.ok) return within(`[${index}]`, parsed)
    values.push(parsed.value)
  }
  return accept(values)
}

export function isCalendarDate(value: string): boolean {
  const time = DATE_PATTERN.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value)
}

function isTimeZone(value: string): boolean {
  if (!TIME_ZONE_PATTERN.test(value)) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value })
    return true
  } catch {
    return false
  }
}

export function parsePieceSchedule(input: unknown): LoteParseResult<PieceSchedule> {
  if (!isRecord(input)) return refuse("La fecha de la pieza no es válida.")
  const { date, time, timeZone } = input
  if (typeof date !== "string" || !isCalendarDate(date)) {
    return refuse("La fecha debe existir y tener el formato AAAA-MM-DD.", "date")
  }
  if (typeof time !== "string" || !TIME_PATTERN.test(time)) {
    return refuse("La hora debe tener el formato HH:MM.", "time")
  }
  if (typeof timeZone !== "string" || !isTimeZone(timeZone)) {
    return refuse("La zona horaria debe ser un nombre como America/Lima.", "timeZone")
  }
  return accept({ date, time, timeZone })
}

function wallClockOf(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant)
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    read("hour"),
    read("minute"),
    read("second"),
  )
}

export function scheduleInstant({ date, time, timeZone }: PieceSchedule): number | undefined {
  const wall = Date.parse(`${date}T${time}:00Z`)
  const matches = [wall - DAY_MS, wall + DAY_MS]
    .map((near) => wall - (wallClockOf(near, timeZone) - near))
    .filter((instant) => wallClockOf(instant, timeZone) === wall)
  return matches.length === 0 ? undefined : Math.min(...matches)
}

function parseMediaFile(input: unknown): LoteParseResult<PieceMediaFile> {
  if (!isRecord(input)) return refuse("El archivo de la pieza no es válido.")
  const { id, type, width, height, durationMs, loteId } = input
  if (!isId(id)) return refuse("El identificador del archivo no es válido.")
  if (loteId !== undefined && !isId(loteId)) {
    return refuse("El lote de origen del archivo no es válido.")
  }
  const origin = loteId === undefined ? {} : { loteId }
  if (typeof input.mime !== "string" || !Object.hasOwn(MEDIA_FILES, input.mime)) {
    return refuse(`El archivo debe ser de tipo ${Object.keys(MEDIA_FILES).join(", ")}.`)
  }
  const mime = input.mime as MediaMime
  const expected = MEDIA_FILES[mime].type
  if (type !== expected) return refuse(`Un archivo ${mime} debe tener el tipo ${expected}.`)
  if (!isCount(width, LOTE_LIMITS.mediaSide) || !isCount(height, LOTE_LIMITS.mediaSide)) {
    return refuse("El ancho y el alto del archivo deben ser píxeles enteros.")
  }
  if (expected === "image") {
    return durationMs === undefined
      ? accept({ id, type: expected, mime, width, height, ...origin })
      : refuse("Una imagen no tiene duración.")
  }
  return isCount(durationMs, LOTE_LIMITS.mediaDurationMs)
    ? accept({ id, type: expected, mime, width, height, durationMs, ...origin })
    : refuse("La duración del vídeo debe estar en milisegundos enteros.")
}

export function parsePieceMedia(input: unknown): LoteParseResult<PieceMedia> {
  const file = parseMediaFile(input)
  if (!file.ok || !isRecord(input) || input.versions === undefined) return file
  const versions = parseList(
    input.versions,
    LOTE_LIMITS.mediaVersions,
    `Las versiones de un archivo deben ser una lista de ${LOTE_LIMITS.mediaVersions} o menos.`,
    parseMediaFile,
  )
  if (!versions.ok) return within("versions", versions)
  return versions.value.length === 0 ? file : accept({ ...file.value, versions: versions.value })
}

export function withMediaVersion(
  media: readonly PieceMedia[],
  index: number,
  file: PieceMediaFile,
): readonly PieceMedia[] {
  return media.map((entry, at) => {
    if (at !== index || entry.id === file.id) return entry
    const { versions = [], ...current } = entry
    return { ...file, versions: [current, ...versions.filter(({ id }) => id !== file.id)] }
  })
}

function parseHashtag(input: unknown): LoteParseResult<string> {
  const text = typeof input === "string" ? input.trim() : ""
  const hashtag = text.startsWith("#") ? text : `#${text}`
  return HASHTAG_PATTERN.test(hashtag) && hashtag.length <= LOTE_LIMITS.hashtagLength
    ? accept(hashtag)
    : refuse("Cada hashtag debe ser una sola palabra.")
}

export function parsePieceContent(input: unknown): LoteParseResult<PieceContent> {
  if (!isRecord(input)) return refuse("La pieza no es válida.")
  const network = PIECE_NETWORKS.find((candidate) => candidate === input.network)
  if (network === undefined) {
    return refuse(`La red debe ser una de estas: ${PIECE_NETWORKS.join(", ")}.`, "network")
  }
  const format = PIECE_FORMATS.find((candidate) => candidate === input.format)
  if (format === undefined) {
    return refuse(`El formato debe ser uno de estos: ${PIECE_FORMATS.join(", ")}.`, "format")
  }
  const { text } = input
  if (typeof text !== "string" || text.length > LOTE_LIMITS.textLength) {
    return refuse(`El texto debe tener ${LOTE_LIMITS.textLength} caracteres o menos.`, "text")
  }
  const hashtags = parseList(
    input.hashtags,
    LOTE_LIMITS.hashtags,
    `Los hashtags deben ser una lista de ${LOTE_LIMITS.hashtags} o menos.`,
    parseHashtag,
  )
  if (!hashtags.ok) return within("hashtags", hashtags)
  const media = parseList(
    input.media,
    LOTE_LIMITS.media,
    `Los archivos deben ser una lista de ${LOTE_LIMITS.media} o menos.`,
    parsePieceMedia,
  )
  if (!media.ok) return within("media", media)
  const content = { network, format, text, hashtags: hashtags.value, media: media.value }
  if (input.schedule === undefined) return accept(content)
  const schedule = parsePieceSchedule(input.schedule)
  return schedule.ok
    ? accept({ ...content, schedule: schedule.value })
    : within("schedule", schedule)
}

function parseNewPiece(input: unknown): LoteParseResult<NewPiece> {
  const content = parsePieceContent(input)
  if (!content.ok || !isRecord(input)) return content
  const { textApproved = false } = input
  if (typeof textApproved !== "boolean") {
    return refuse("La aprobación del texto debe ser verdadero o falso.", "textApproved")
  }
  return textApproved ? accept({ ...content.value, textApproved }) : content
}

function parseApprovedParts(input: unknown): LoteParseResult<readonly PiecePart[]> {
  const error = "Las partes aprobadas de la pieza no son válidas."
  const parts = parseList(input, PIECE_PARTS.length, error, (entry) => {
    const part = PIECE_PARTS.find((candidate) => candidate === entry)
    return part === undefined ? refuse(error) : accept(part)
  })
  return parts.ok && new Set(parts.value).size !== parts.value.length ? refuse(error) : parts
}

function parseFailure(input: unknown): LoteParseResult<string> {
  const failure = typeof input === "string" ? input.trim() : ""
  return failure !== "" && failure.length <= LOTE_LIMITS.failureLength
    ? accept(failure)
    : refuse(`El motivo del fallo debe tener entre 1 y ${LOTE_LIMITS.failureLength} caracteres.`)
}

export function parseEvidence(input: unknown): LoteParseResult<PublicationEvidence> {
  if (!isRecord(input)) return refuse("La prueba de la publicación no es válida.")
  const { link } = input
  const text = typeof input.text === "string" ? input.text.trim() : ""
  if (text === "" || text.length > LOTE_LIMITS.evidenceLength) {
    return refuse(
      `La prueba de la publicación debe tener entre 1 y ${LOTE_LIMITS.evidenceLength} caracteres.`,
    )
  }
  if (link === undefined) return accept({ text })
  return typeof link === "string" && link.length <= LOTE_LIMITS.linkLength && isMetaLink(link)
    ? accept({ text, link })
    : refuse("El enlace de la publicación no es de Meta.", "link")
}

function isMetaLink(link: string): boolean {
  return /^\S+$/.test(link) && META_ORIGINS.some((origin) => link.startsWith(`${origin}/`))
}

function isMetaOutcome(value: unknown): value is MetaOutcome {
  return value === "published" || value === "scheduled_in_meta"
}

function parseOrigin(input: Record<string, unknown>): LoteParseResult<Omit<Lote, "id">> {
  const { clientId, threadId } = input
  if (!isId(clientId)) return refuse("El identificador del cliente no es válido.")
  if (threadId === undefined) return accept({ clientId })
  return isSessionThreadId(threadId)
    ? accept({ clientId, threadId })
    : refuse("La conversación de origen no es válida.")
}

export function parseLoteCommand(input: unknown): LoteParseResult<LoteCommand> {
  if (!isRecord(input)) return refuse("El cambio del lote no es válido.")
  const { kind, pieceId, revision } = input
  if (kind === "create") {
    const origin = parseOrigin(input)
    if (!origin.ok) return origin
    const pieces = parseList(
      input.pieces,
      LOTE_LIMITS.pieces,
      `Un lote debe tener entre 1 y ${LOTE_LIMITS.pieces} piezas.`,
      parseNewPiece,
    )
    if (!pieces.ok) return within("pieces", pieces)
    return pieces.value.length === 0
      ? refuse(`Un lote debe tener entre 1 y ${LOTE_LIMITS.pieces} piezas.`, "pieces")
      : accept({ kind, ...origin.value, pieces: pieces.value })
  }
  if (!isId(pieceId)) return refuse("El identificador de la pieza no es válido.", "pieceId")
  if (!isCount(revision)) return refuse("La versión de la pieza no es válida.", "revision")
  switch (kind) {
    case "edit": {
      const content = parsePieceContent(input.content)
      return content.ok
        ? accept({ kind, pieceId, revision, content: content.value })
        : within("content", content)
    }
    case "schedule": {
      const schedule = parsePieceSchedule(input.schedule)
      return schedule.ok
        ? accept({ kind, pieceId, revision, schedule: schedule.value })
        : within("schedule", schedule)
    }
    case "doubt":
    case "fail": {
      const failure = parseFailure(input.failure)
      return failure.ok ? accept({ kind, pieceId, revision, failure: failure.value }) : failure
    }
    case "approve":
    case "approve_text":
      return accept({ kind, pieceId, revision })
    case "publish": {
      const { outcome } = input
      if (!isMetaOutcome(outcome)) return refuse("El resultado en Meta no es válido.", "outcome")
      const evidence = parseEvidence(input.evidence)
      return evidence.ok
        ? accept({ kind, pieceId, revision, outcome, evidence: evidence.value })
        : within("evidence", evidence)
    }
    case "resolve": {
      const { outcome } = input
      return isMetaOutcome(outcome) || outcome === "failed"
        ? accept({ kind, pieceId, revision, outcome })
        : refuse("El resultado en Meta no es válido.", "outcome")
    }
    default:
      return refuse("El cambio del lote no es válido.")
  }
}

function parseLote(input: unknown): LoteParseResult<Lote> {
  if (!isRecord(input) || !isId(input.id)) return refuse("El lote no es válido.")
  const origin = parseOrigin(input)
  return origin.ok ? accept({ id: input.id, ...origin.value }) : origin
}

function parsePiece(input: unknown): LoteParseResult<Piece> {
  if (!isRecord(input)) return refuse("La pieza no es válida.")
  const { id, loteId, clientId, revision } = input
  const status = PIECE_STATUSES.find((candidate) => candidate === input.status)
  if (!isId(id) || !isId(loteId) || !isId(clientId) || !isCount(revision) || !status) {
    return refuse("La pieza no es válida.")
  }
  const content = parsePieceContent(input)
  if (!content.ok) return content
  if (content.value.schedule === undefined && status !== "draft" && status !== "approved") {
    return refuse("Falta la fecha de una pieza programada.")
  }
  const approved =
    input.approvedParts === undefined ? undefined : parseApprovedParts(input.approvedParts)
  if (approved?.ok === false) return within("approvedParts", approved)
  const piece = {
    ...content.value,
    id,
    loteId,
    clientId,
    revision,
    status,
    ...(approved === undefined ? {} : { approvedParts: approved.value }),
  }
  if (status === "scheduled_in_meta" || (status === "published" && input.evidence !== undefined)) {
    const evidence = parseEvidence(input.evidence)
    return evidence.ok ? accept({ ...piece, evidence: evidence.value }) : evidence
  }
  if (status !== "failed" && status !== "doubtful") return accept(piece)
  const failure = parseFailure(input.failure)
  return failure.ok ? accept({ ...piece, failure: failure.value }) : failure
}

export function parseLotesSnapshot(input: unknown): LoteParseResult<LotesSnapshot> {
  if (!isRecord(input)) return refuse("La lista de lotes no es válida.")
  const unlimited = Number.POSITIVE_INFINITY
  const lotes = parseList(input.lotes, unlimited, "La lista de lotes no es válida.", parseLote)
  if (!lotes.ok) return lotes
  const pieces = parseList(input.pieces, unlimited, "La lista de piezas no es válida.", parsePiece)
  if (!pieces.ok) return pieces
  const clientOf = new Map(lotes.value.map((lote) => [lote.id, lote.clientId]))
  if (clientOf.size !== lotes.value.length) return refuse("Hay dos lotes con el mismo id.")
  if (new Set(pieces.value.map((piece) => piece.id)).size !== pieces.value.length) {
    return refuse("Hay dos piezas con el mismo id.")
  }
  return pieces.value.every((piece) => clientOf.get(piece.loteId) === piece.clientId)
    ? accept({ lotes: lotes.value, pieces: pieces.value })
    : refuse("Una pieza no corresponde a su lote y su cliente.")
}
