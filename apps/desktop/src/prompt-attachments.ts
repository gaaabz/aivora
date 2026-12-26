import {
  base64Size,
  isBase64,
  PDF_TYPE,
  type PromptAttachment,
  type PromptAttachmentMimeType,
  parsePromptDocument,
  WORD_TYPE,
} from "@aivora/contracts"

export const PROMPT_ATTACHMENT_MIME_TYPES: readonly PromptAttachmentMimeType[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
  "text/markdown",
  "application/json",
  PDF_TYPE,
  WORD_TYPE,
]

export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

export type PromptAttachmentsValidation =
  | { readonly ok: true; readonly attachments: readonly PromptAttachment[] }
  | { readonly ok: false; readonly message: string }

function isAllowedMimeType(value: string): value is PromptAttachmentMimeType {
  return (PROMPT_ATTACHMENT_MIME_TYPES as readonly string[]).includes(value)
}

export function validatePromptAttachments(value: unknown): PromptAttachmentsValidation {
  if (value === undefined) return { ok: true, attachments: [] }
  if (!Array.isArray(value)) return { ok: false, message: "attachments must be an array" }
  if (value.length > MAX_ATTACHMENTS) {
    return { ok: false, message: `attachments must hold at most ${String(MAX_ATTACHMENTS)} items` }
  }
  const attachments: PromptAttachment[] = []
  for (const [index, item] of value.entries()) {
    const at = `attachments[${String(index)}]`
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { ok: false, message: `${at} must be an object` }
    }
    const { name, mimeType, data, document: raw } = item as Record<string, unknown>
    if (typeof name !== "string" || name.trim().length === 0) {
      return { ok: false, message: `${at}.name must be a non-blank string` }
    }
    if (typeof mimeType !== "string" || !isAllowedMimeType(mimeType)) {
      return { ok: false, message: `${at}.mimeType is not an allowed attachment type` }
    }
    const document = raw === undefined ? undefined : parsePromptDocument(raw)
    if (
      (raw !== undefined && document === undefined) ||
      (document === undefined && mimeType === WORD_TYPE) ||
      (document !== undefined && mimeType !== WORD_TYPE && mimeType !== PDF_TYPE)
    ) {
      return { ok: false, message: `${at}.document is not a valid reading of the file` }
    }
    if (!isBase64(data) && !(data === "" && document !== undefined)) {
      return { ok: false, message: `${at}.data must be base64 without a data: prefix` }
    }
    if (base64Size(data) > MAX_ATTACHMENT_BYTES) {
      return {
        ok: false,
        message: `${at}.data must decode to at most ${String(MAX_ATTACHMENT_BYTES)} bytes`,
      }
    }
    attachments.push({ name, mimeType, data, ...(document === undefined ? {} : { document }) })
  }
  return { ok: true, attachments }
}
