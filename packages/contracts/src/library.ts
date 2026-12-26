import { isClientId } from "./client.ts"
import { isMediaId, type LoteParseResult, type PieceMediaFile, parsePieceMedia } from "./lote.ts"

export const PREPARE_PIECE_TOOL = "prepare_piece"
export const LIST_IMPORTS_TOOL = "list_imports"
export const VIEW_IMAGE_TOOL = "look_at_image"
export const SAVE_ATTACHMENT_TOOL = "save_attachment"
export const LIST_WEB_IMAGES_TOOL = "list_web_images"
export const SAVE_WEB_IMAGE_TOOL = "save_web_image"
export const LIBRARY_PATH = "/library"
export const LIBRARY_FILES_PATH = "/library/files"
export const LIBRARY_PHOTO_PATH = "/library/photo"

const MEGABYTE = 1024 * 1024

export const LIBRARY_LIMITS = {
  imageBytes: 30 * MEGABYTE,
  storedImageBytes: 40 * MEGABYTE,
  videoBytes: 200 * MEGABYTE,
  audioBytes: 100 * MEGABYTE,
  imagePixels: 50_000_000,
  imageSide: 16_384,
  storedSide: 2560,
  nameLength: 120,
} as const

export interface FileSource {
  readonly id: string
  readonly name: string
}

export interface AudioFile {
  readonly id: string
  readonly type: "audio"
  readonly mime: "audio/mp4"
  readonly durationMs: number
}

export type LibraryFile = PieceMediaFile | AudioFile

export interface WebOrigin {
  readonly image: string
  readonly page?: string
}

export interface ImportedFile {
  readonly clientId: string
  readonly name: string
  readonly file: LibraryFile
  readonly from?: readonly FileSource[]
  readonly recreates?: string
  readonly madeWithAi?: true
  readonly web?: WebOrigin
}

export const LIBRARY_REFUSALS = [
  "malformed_request",
  "unknown_client",
  "unknown_media",
  "unsupported_type",
  "invalid_file",
  "too_large",
  "in_use",
  "converter_missing",
  "cancelled",
  "library_failed",
] as const

export type LibraryRefusalCode = (typeof LIBRARY_REFUSALS)[number]

export interface ConversionProgress {
  readonly stage: "waiting" | "converting"
  readonly percent: number
}

export const FILE_HEAD_BYTES = 64

function headText(head: Uint8Array): string {
  return String.fromCharCode(...head.subarray(0, FILE_HEAD_BYTES))
}

export function isMov(head: Uint8Array): boolean {
  return /^.{4}(ftypqt {2}|wide|mdat|moov)/s.test(headText(head))
}

export function isHeic(head: Uint8Array): boolean {
  const text = headText(head)
  return /^.{4}ftyp(heic|heix|heim|heis|mif1)/s.test(text) && !text.includes("avif")
}

export type AudioFormat = "mp3" | "wav" | "mov"

export function audioFormat(head: Uint8Array, name = ""): AudioFormat | undefined {
  const text = headText(head)
  if (/^RIFF.{4}WAVE/s.test(text)) return "wav"
  if (/^(ID3|\xff[\xe2\xe3\xf2\xf3\xfa\xfb])/.test(text)) return "mp3"
  const apple = /^.{4}ftypM4[AB] /s.test(text)
  return apple || (/^.{4}ftyp/s.test(text) && /\.m4a$/i.test(name)) ? "mov" : undefined
}

export interface LibraryRemoval {
  readonly clientId: string
  readonly id: string
  readonly confirmed: boolean
}

export function mediaName(input: string): string {
  const visible = input.replace(/[\p{C}\s]+/gu, " ").trim()
  const clean = [...visible].slice(0, LIBRARY_LIMITS.nameLength).join("").trim()
  return clean === "" ? "Sin nombre" : clean
}

const MAX_URL_LENGTH = 2048
const WEB_URL = /^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/i

export function isWebUrl(input: unknown): input is string {
  return typeof input === "string" && input.length <= MAX_URL_LENGTH && WEB_URL.test(input)
}

function parseOrigin(input: unknown): WebOrigin | undefined {
  const { image, page } = (input ?? {}) as Record<string, unknown>
  if (!isWebUrl(image)) return undefined
  return { image, ...(isWebUrl(page) ? { page } : {}) }
}

function parseSources(input: unknown): readonly FileSource[] {
  return (Array.isArray(input) ? input : []).flatMap((entry) => {
    const { id, name } = (entry ?? {}) as Record<string, unknown>
    return isMediaId(id) && typeof name === "string" ? [{ id, name: mediaName(name) }] : []
  })
}

function parseAudio(input: unknown): AudioFile | undefined {
  const { id, type, mime, durationMs } = (input ?? {}) as Record<string, unknown>
  return isMediaId(id) &&
    type === "audio" &&
    mime === "audio/mp4" &&
    Number.isSafeInteger(durationMs) &&
    Number(durationMs) > 0
    ? { id, type, mime, durationMs: Number(durationMs) }
    : undefined
}

function parseLibraryFile(input: unknown): LibraryFile | undefined {
  const parsed = parsePieceMedia(input)
  return parsed.ok ? parsed.value : parseAudio(input)
}

function parseImportedFile(input: unknown): ImportedFile | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { clientId, name, file, recreates, madeWithAi } = input as Record<string, unknown>
  if (!isClientId(clientId) || typeof name !== "string") return undefined
  if (recreates !== undefined && !isMediaId(recreates)) return undefined
  const parsed = parseLibraryFile(file)
  if (parsed === undefined) return undefined
  const from = parseSources((input as Record<string, unknown>).from)
  const web = parseOrigin((input as Record<string, unknown>).web)
  return {
    clientId,
    name: mediaName(name),
    file: parsed,
    ...(from.length === 0 ? {} : { from }),
    ...(recreates === undefined ? {} : { recreates }),
    ...(madeWithAi === true ? { madeWithAi } : {}),
    ...(web === undefined ? {} : { web }),
  }
}

export function parseImportedFiles(input: unknown): LoteParseResult<readonly ImportedFile[]> {
  const files = Array.isArray(input) ? input.map(parseImportedFile) : [undefined]
  return files.every((entry) => entry !== undefined)
    ? { ok: true, value: files }
    : { ok: false, error: "La lista de archivos importados no es válida." }
}
