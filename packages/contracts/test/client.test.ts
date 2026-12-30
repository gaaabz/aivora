import { describe, expect, it } from "vitest"

import { CLIENT_LIMITS, parseClientDraft, parseClients } from "../src/index.ts"

const DRAFT = { name: "Sol", initials: "S", color: "#22C55E", brandNotes: "" }

describe("parseClientDraft", () => {
  it("trims the texts and drops an empty folder and unknown fields", () => {
    expect(
      parseClientDraft({ ...DRAFT, name: " Sol ", initials: " S ", folder: " ", extra: 1 }),
    ).toEqual({ ok: true, value: DRAFT })
  })

  it("keeps the id and the folder", () => {
    const draft = { ...DRAFT, id: "a-1", folder: "C:\\sol" }
    expect(parseClientDraft(draft)).toEqual({ ok: true, value: draft })
  })

  it("keeps the Meta accounts as they are written and drops the empty ones", () => {
    const input = { ...DRAFT, facebookAccount: " Café  Andino ", instagramAccount: " " }
    expect(parseClientDraft(input)).toEqual({
      ok: true,
      value: { ...DRAFT, facebookAccount: "Café Andino" },
    })
  })

  it.each([
    ["not an object", null],
    ["long account", { ...DRAFT, facebookAccount: "x".repeat(CLIENT_LIMITS.accountLength + 1) }],
    ["empty name", { ...DRAFT, name: " " }],
    ["long name", { ...DRAFT, name: "x".repeat(CLIENT_LIMITS.nameLength + 1) }],
    ["empty initials", { ...DRAFT, initials: "" }],
    ["long initials", { ...DRAFT, initials: "ABCD" }],
    ["bad color", { ...DRAFT, color: "red" }],
    ["missing notes", { ...DRAFT, brandNotes: undefined }],
    ["long notes", { ...DRAFT, brandNotes: "x".repeat(CLIENT_LIMITS.brandNotesLength + 1) }],
    ["folder that is not text", { ...DRAFT, folder: 3 }],
    ["id that is a path", { ...DRAFT, id: "../x" }],
  ])("refuses %s", (_name, input) => {
    expect(parseClientDraft(input).ok).toBe(false)
  })
})

describe("parseClients", () => {
  it("reads the name of a linked page, which a draft can only remove", () => {
    const client = { ...DRAFT, id: "a", metaPageName: "Sol Lima" }
    expect(parseClients([client])).toEqual({ ok: true, value: [client] })
    expect(parseClientDraft({ ...client, unlinkMetaPage: true })).toEqual({
      ok: true,
      value: { ...DRAFT, id: "a", unlinkMetaPage: true },
    })
  })

  it("needs a list whose clients have distinct ids", () => {
    const client = { ...DRAFT, id: "a" }
    expect(parseClients([client, { ...client, id: "b" }])).toMatchObject({ ok: true })
    expect(parseClients([client, client]).ok).toBe(false)
    expect(parseClients([DRAFT]).ok).toBe(false)
    expect(parseClients({}).ok).toBe(false)
  })
})
