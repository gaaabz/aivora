import { describe, expect, it } from "vitest"

import {
  isSubstituteFont,
  parseBrandCommand,
  parseBrandDraft,
  parseBrandSheet,
  parseBrandValue,
} from "../src/index.ts"

const COLOR = { kind: "color", hex: "#e0452b", text: "Titulares" }

describe("the brand sheet", () => {
  it("normalizes a colour and refuses anything that is not a hex", () => {
    expect(parseBrandValue(COLOR)).toEqual({
      ok: true,
      value: { kind: "color", hex: "#E0452B", text: "Titulares" },
    })
    expect(parseBrandValue({ ...COLOR, hex: "red" })).toMatchObject({ ok: false, field: "hex" })
  })

  it("keeps one word, emoji or hashtag per value", () => {
    for (const value of [
      { kind: "word", text: "los chicos" },
      { kind: "emoji", text: "🧡" },
      { kind: "hashtag", text: "#PanDeBarrio" },
    ]) {
      expect(parseBrandValue(value)).toEqual({ ok: true, value })
    }
    for (const value of [
      { kind: "word", text: "vecina, lonche" },
      { kind: "emoji", text: "👋 al saludar" },
      { kind: "hashtag", text: "#Uno #Dos" },
    ]) {
      expect(parseBrandValue(value)).toMatchObject({ ok: false, field: "text" })
    }
  })

  it("asks where every value comes from", () => {
    expect(
      parseBrandDraft({ value: COLOR, evidence: { images: [], person: false } }),
    ).toMatchObject({ ok: false, field: "fromImages" })
    expect(parseBrandDraft({ value: COLOR, evidence: { images: ["a", "a"] } })).toMatchObject({
      ok: true,
      value: { evidence: { images: ["a"], person: false } },
    })
  })

  it("keeps line breaks and emojis of a caption", () => {
    const text = "¡Hola! 👩‍🍳\n\nPan"
    const value = { kind: "reference", imageId: "a", source: "own", network: "instagram", text }
    expect(parseBrandValue(value)).toEqual({ ok: true, value })
  })

  it("reads commands and sheets, and refuses broken ones", () => {
    const command = { clientId: "sol", revision: 2, action: { kind: "accept", ids: ["a"] } }
    expect(parseBrandCommand(command)).toEqual({ ok: true, value: command })
    expect(parseBrandCommand({ ...command, action: { kind: "accept", ids: [] } })).toMatchObject({
      ok: false,
    })
    const sheet = {
      clientId: "sol",
      revision: 0,
      items: [],
      proposals: [],
      doubts: [],
      fonts: [],
      versions: [],
    }
    expect(parseBrandSheet(sheet)).toEqual(sheet)
    expect(parseBrandSheet({ ...sheet, items: [{ id: "a" }] })).toBeUndefined()
  })

  it("marks a similar font until the real file is there", () => {
    const font = {
      kind: "font",
      role: "body",
      family: "Montserrat",
      seen: "Poppins",
      text: "",
    } as const
    const file = {
      id: "f",
      name: "f.ttf",
      family: "Montserrat",
      weight: "400",
      style: "normal",
      own: true,
    } as const
    expect(isSubstituteFont(font, [])).toBe(true)
    expect(isSubstituteFont({ ...font, seen: "montserrat" }, [])).toBe(false)
    expect(isSubstituteFont(font, [file])).toBe(false)
  })
})
