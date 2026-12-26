export const PDF_TYPE = "application/pdf"
export const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

export type PromptAttachmentMimeType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "text/plain"
  | "text/markdown"
  | "application/json"
  | typeof PDF_TYPE
  | typeof WORD_TYPE

export interface DocumentPicture {
  readonly name: string
  readonly mimeType: "image/png" | "image/jpeg"
  readonly data: string
}

export interface PromptDocument {
  readonly text: string
  readonly pictures: readonly DocumentPicture[]
  readonly cut?: string
}

export interface PromptAttachment {
  readonly name: string
  readonly mimeType: PromptAttachmentMimeType
  readonly data: string
  readonly document?: PromptDocument
}

const MEGABYTE = 1024 * 1024

export const DOCUMENT_LIMITS = {
  fileBytes: 30 * MEGABYTE,
  textLength: 120_000,
  pictures: 24,
  picturesBytes: 8 * MEGABYTE,
  messagePicturesBytes: 16 * MEGABYTE,
  cutLength: 1000,
  nameLength: 60,
} as const

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export function base64Size(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
  return (data.length / 4) * 3 - padding
}

export function isBase64(value: unknown): value is string {
  return typeof value === "string" && value.length % 4 === 0 && BASE64.test(value)
}

export function picturesSize({ pictures }: PromptDocument): number {
  return pictures.reduce((sum, { data }) => sum + base64Size(data), 0)
}

function isText(value: unknown, most: number): value is string {
  return typeof value === "string" && value.length <= most
}

function parsePicture(value: unknown): DocumentPicture | undefined {
  const { name, mimeType, data } = (value ?? {}) as Record<string, unknown>
  if (!isText(name, DOCUMENT_LIMITS.nameLength) || !isBase64(data)) return undefined
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") return undefined
  return { name, mimeType, data }
}

export function parsePromptDocument(value: unknown): PromptDocument | undefined {
  const { text, pictures, cut } = (value ?? {}) as Record<string, unknown>
  if (!isText(text, DOCUMENT_LIMITS.textLength)) return undefined
  if (cut !== undefined && !isText(cut, DOCUMENT_LIMITS.cutLength)) return undefined
  if (!Array.isArray(pictures) || pictures.length > DOCUMENT_LIMITS.pictures) return undefined
  const parsed = pictures.map(parsePicture).filter((picture) => picture !== undefined)
  if (parsed.length < pictures.length) return undefined
  const document = { text, pictures: parsed, ...(cut === undefined ? {} : { cut }) }
  return picturesSize(document) > DOCUMENT_LIMITS.picturesBytes ? undefined : document
}
