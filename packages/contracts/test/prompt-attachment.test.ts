import { describe, expect, it } from "vitest"
import { DOCUMENT_LIMITS, parsePromptDocument } from "../src/index.ts"

const PICTURE = { name: "Página 1", mimeType: "image/png", data: "aGk=" }

describe("the reading of a document", () => {
  it("is accepted as it is, with or without a cut", () => {
    const full = { text: "hola", pictures: [PICTURE], cut: "Falta el final." }
    expect(parsePromptDocument(full)).toEqual(full)
    expect(parsePromptDocument({ text: "", pictures: [] })).toEqual({ text: "", pictures: [] })
  })

  it.each([
    ["nothing", null],
    ["no pictures", { text: "a" }],
    ["too much text", { text: "a".repeat(DOCUMENT_LIMITS.textLength + 1), pictures: [] }],
    ["a cut that is not text", { text: "a", pictures: [], cut: 1 }],
    ["another picture type", { text: "a", pictures: [{ ...PICTURE, mimeType: "image/svg+xml" }] }],
    ["a picture that is not base64", { text: "a", pictures: [{ ...PICTURE, data: "a b" }] }],
    [
      "too many pictures",
      { text: "a", pictures: Array.from({ length: DOCUMENT_LIMITS.pictures + 1 }, () => PICTURE) },
    ],
  ])("is refused with %s", (_label, value) => {
    expect(parsePromptDocument(value)).toBeUndefined()
  })
})
