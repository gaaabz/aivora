import { WORD_TYPE } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  PROMPT_ATTACHMENT_MIME_TYPES,
  validatePromptAttachments,
} from "../src/prompt-attachments.ts"

const DOCUMENT = { text: "hola", pictures: [] }
const PNG = { name: "shot.png", mimeType: "image/png", data: "aGVsbG8=" }

function bytesOf(size: number): string {
  return Buffer.alloc(size, 1).toString("base64")
}

describe("the attachment validator shared by the bridge and main", () => {
  it("accepts every allowed type and hands the attachments back unchanged", () => {
    const attachments = PROMPT_ATTACHMENT_MIME_TYPES.map((mimeType) => ({
      name: "file",
      mimeType,
      data: "aGVsbG8=",
      ...(mimeType === WORD_TYPE ? { document: DOCUMENT } : {}),
    }))
    expect(PROMPT_ATTACHMENT_MIME_TYPES).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "text/plain",
      "text/markdown",
      "application/json",
      "application/pdf",
      WORD_TYPE,
    ])
    expect(validatePromptAttachments(attachments)).toEqual({ ok: true, attachments })
  })

  it("lets a document that was read travel without its file", () => {
    const word = { name: "m.docx", mimeType: WORD_TYPE, data: "", document: DOCUMENT }
    expect(validatePromptAttachments([word])).toEqual({ ok: true, attachments: [word] })
  })

  it("treats undefined as no attachments", () => {
    expect(validatePromptAttachments(undefined)).toEqual({ ok: true, attachments: [] })
  })

  it("accepts exactly the item and size limits", () => {
    const full = Array.from({ length: MAX_ATTACHMENTS }, () => PNG)
    expect(validatePromptAttachments(full).ok).toBe(true)
    const big = { ...PNG, data: bytesOf(MAX_ATTACHMENT_BYTES) }
    expect(validatePromptAttachments([big]).ok).toBe(true)
  })

  it.each([
    ["a non-array", "nope"],
    ["more than ten items", Array.from({ length: MAX_ATTACHMENTS + 1 }, () => PNG)],
    ["a non-object item", [42]],
    ["a null item", [null]],
    ["a blank name", [{ ...PNG, name: "   " }]],
    ["a missing name", [{ mimeType: PNG.mimeType, data: PNG.data }]],
    ["a disallowed mime type", [{ ...PNG, mimeType: "application/x-msdownload" }]],
    ["an inherited mime type name", [{ ...PNG, mimeType: "constructor" }]],
    ["a non-string data", [{ ...PNG, data: 5 }]],
    ["a data: prefix", [{ ...PNG, data: "data:image/png;base64,aGVsbG8=" }]],
    ["invalid base64 characters", [{ ...PNG, data: "aGV$bG8=" }]],
    ["base64 with a bad length", [{ ...PNG, data: "aGVsbG8" }]],
    ["empty data", [{ ...PNG, data: "" }]],
    ["a Word file nobody read", [{ ...PNG, mimeType: WORD_TYPE }]],
    ["an image with a document", [{ ...PNG, document: DOCUMENT }]],
    ["a wrong document", [{ ...PNG, mimeType: WORD_TYPE, document: { text: 1 } }]],
    ["data over 5 MiB decoded", [{ ...PNG, data: bytesOf(MAX_ATTACHMENT_BYTES + 1) }]],
  ])("rejects %s with a message", (_label, value) => {
    const result = validatePromptAttachments(value)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message.length).toBeGreaterThan(0)
  })
})
