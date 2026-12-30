import { describe, expect, it } from "vitest"

import {
  type Piece,
  parsePublicationCommand,
  parsePublications,
  pieceCaption,
  publicationAccount,
  publicationMode,
  publicationProblem,
} from "../src/index.ts"

const PIECE: Piece = {
  id: "p",
  loteId: "l",
  clientId: "c",
  revision: 3,
  status: "scheduled",
  network: "facebook",
  format: "post",
  text: "Hola",
  hashtags: ["#lima", "#cafe"],
  media: [],
  schedule: { date: "2026-12-31", time: "09:30", timeZone: "America/Lima" },
}
const VIDEO = {
  id: "v",
  type: "video",
  mime: "video/mp4",
  width: 1080,
  height: 1920,
  durationMs: 15_000,
} as const
const CLIENT = { facebookAccount: "Café Andino" }
const RECORD = {
  id: "x",
  pieceId: "p",
  clientId: "c",
  revision: 3,
  network: "facebook",
  mode: "now",
  account: "Café Andino",
  status: "published",
  startedAt: "2026-12-22T10:00:00.000Z",
  endedAt: "2026-12-22T10:05:00.000Z",
  steps: [{ at: "2026-12-22T10:00:01.000Z", text: "Abrió Meta" }],
  evidence: { text: "Tu publicación está publicada", link: "https://www.facebook.com/x/posts/1" },
}

describe("what can be published", () => {
  it("accepts an approved and scheduled piece of a client with its account", () => {
    expect(publicationProblem(PIECE, CLIENT)).toBeUndefined()
  })

  it.each([
    ["another network", { network: "linkedin" }],
    ["a story", { format: "story" }],
    ["a draft", { status: "draft" }],
    ["a doubtful piece", { status: "doubtful" }],
    ["Instagram without files", { network: "instagram" }],
    ["a video without file", { format: "video" }],
    ["an empty piece", { text: "", hashtags: [] }],
    ["a text that is too long", { text: "x".repeat(4096) }],
  ] as const)("refuses %s", (_name, change) => {
    const client = { ...CLIENT, instagramAccount: "andino" }
    expect(publicationProblem({ ...PIECE, ...change }, client)).toEqual(expect.any(String))
  })

  it("uses the linked page as the Facebook account", () => {
    const client = { ...CLIENT, instagramAccount: "andino", metaPageName: "Café Lima" }
    expect(publicationAccount("facebook", client)).toBe("Café Lima")
    expect(publicationAccount("instagram", client)).toBe("andino")
  })

  it("asks for the Instagram account, and lets a Facebook page be chosen later", () => {
    expect(publicationProblem(PIECE, {})).toBeUndefined()
    expect(publicationProblem(PIECE, undefined)).toContain("cliente")
    const post = { ...PIECE, network: "instagram", format: "video", media: [VIDEO] } as const
    expect(publicationProblem(post, CLIENT)).toContain("Instagram")
  })

  it("schedules a future date and publishes now a past one", () => {
    expect(publicationMode(PIECE, Date.parse("2026-12-31T14:29:00Z"))).toBe("schedule")
    expect(publicationMode(PIECE, Date.parse("2026-12-31T14:30:00Z"))).toBe("now")
  })

  it("joins the text and the hashtags", () => {
    expect(pieceCaption(PIECE)).toBe("Hola\n\n#lima #cafe")
    expect(pieceCaption({ text: "", hashtags: ["#lima"] })).toBe("#lima")
  })
})

describe("publication messages", () => {
  it("accepts a start and a stop, and nothing else", () => {
    const start = { kind: "start", pieceId: "p", revision: 3, mode: "now" }
    expect(parsePublicationCommand({ ...start, files: ["C:\\x"] })).toEqual({
      ok: true,
      value: start,
    })
    expect(parsePublicationCommand({ kind: "stop", id: "x" }).ok).toBe(true)
    expect(parsePublicationCommand({ kind: "use_page", id: "x", name: " Café  Lima " })).toEqual({
      ok: true,
      value: { kind: "use_page", id: "x", name: "Café Lima" },
    })
    expect(parsePublicationCommand({ kind: "use_page", id: "x", name: " " }).ok).toBe(false)
    expect(parsePublicationCommand({ ...start, relink: true })).toMatchObject({
      value: { relink: true },
    })
    for (const input of [null, { ...start, mode: "later" }, { ...start, revision: 0 }, {}]) {
      expect(parsePublicationCommand(input).ok).toBe(false)
    }
  })

  it("keeps a record and refuses a damaged one", () => {
    expect(parsePublications([RECORD])).toEqual({ ok: true, value: [RECORD] })
    const waiting = {
      ...RECORD,
      relink: true,
      request: { need: "confirm_page", pageName: "Café Lima", sharedWith: ["Luna"] },
    }
    expect(parsePublications([waiting])).toEqual({ ok: true, value: [waiting] })
    for (const change of [
      { status: "lost" },
      { request: { need: "password" } },
      { steps: [{ at: "nunca", text: "x" }] },
      { evidence: { text: "Publicada", link: "https://www.facebook.com.evil.example/x" } },
    ]) {
      expect(parsePublications([{ ...RECORD, ...change }]).ok).toBe(false)
    }
  })
})
