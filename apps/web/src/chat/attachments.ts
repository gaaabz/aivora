import {
  DOCUMENT_LIMITS,
  PDF_TYPE,
  type PromptAttachment,
  type PromptAttachmentMimeType,
  type PromptDocument,
  picturesSize,
  WORD_TYPE,
} from "@aivora/contracts"

import type { DocumentKind } from "./documents/document-messages"

export interface ComposerFile {
  readonly filename?: string | undefined
  readonly mediaType: string
  readonly url: string
  readonly document?: PromptDocument
}

const DATA_URL = /^data:[^,]*;base64,(.*)$/su

const MIME_TYPES: readonly PromptAttachmentMimeType[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
  "text/markdown",
  "application/json",
]
const DOCUMENT_TYPES = { pdf: PDF_TYPE, word: WORD_TYPE } as const
const MAX_ATTACHMENTS = 10
const MAX_BASE64_LENGTH = Math.ceil((5 * 1024 * 1024) / 3) * 4

export function documentKind({
  filename = "",
  mediaType,
}: Pick<ComposerFile, "filename" | "mediaType">): DocumentKind | undefined {
  if (mediaType === PDF_TYPE || /\.pdf$/i.test(filename)) return "pdf"
  return mediaType === WORD_TYPE || /\.docx$/i.test(filename) ? "word" : undefined
}

function base64Of({ url }: ComposerFile): string | undefined {
  return DATA_URL.exec(url)?.[1]
}

export function isNativePdf(file: ComposerFile): boolean {
  return documentKind(file) === "pdf" && (base64Of(file)?.length ?? 0) <= MAX_BASE64_LENGTH
}

export function picturesOf({ filename, document }: ComposerFile): readonly ComposerFile[] {
  return (document?.pictures ?? []).map(({ name, mimeType, data }) => ({
    filename: `${filename} · ${name}`,
    mediaType: mimeType,
    url: `data:${mimeType};base64,${data}`,
  }))
}

function mimeTypeOf(file: ComposerFile, name: string): PromptAttachmentMimeType {
  const kind = documentKind(file)
  if (kind !== undefined) return DOCUMENT_TYPES[kind]
  const declared = /\.(md|markdown)$/i.test(name) ? "text/markdown" : file.mediaType
  const known = MIME_TYPES.find((type) => type === declared)
  if (known === undefined) {
    throw new Error(
      `el tipo de «${name}» no se admite; usa imágenes, texto, Markdown, JSON, PDF o Word (.docx)`,
    )
  }
  return known
}

export function toPromptAttachments(files: readonly ComposerFile[]): PromptAttachment[] {
  if (files.length > MAX_ATTACHMENTS) {
    throw new Error(`se admiten como máximo ${String(MAX_ATTACHMENTS)} adjuntos por mensaje`)
  }
  const pictures = files.reduce(
    (sum, { document }) => sum + (document === undefined ? 0 : picturesSize(document)),
    0,
  )
  if (pictures > DOCUMENT_LIMITS.messagePicturesBytes) {
    throw new Error("los documentos juntos pesan demasiado; envíalos en varios mensajes")
  }
  return files.map((file) => {
    const name = file.filename?.trim() || "adjunto"
    const mimeType = mimeTypeOf(file, name)
    const { document } = file
    const data = base64Of(file)
    if (data === undefined) throw new Error(`no se pudo leer el adjunto ${name}`)
    if (data === "") throw new Error(`«${name}» está vacío`)
    if (document !== undefined) {
      return { name, mimeType, data: isNativePdf(file) ? data : "", document }
    }
    if (mimeType === WORD_TYPE) throw new Error(`no se pudo leer el adjunto ${name}`)
    if (data.length > MAX_BASE64_LENGTH) throw new Error(`«${name}» supera el máximo de 5 MB`)
    return { name, mimeType, data }
  })
}
