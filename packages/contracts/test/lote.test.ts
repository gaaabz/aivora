import { describe, expect, it } from "vitest"

import {
  approvedPartsOf,
  keptApprovals,
  LOTE_LIMITS,
  lacksMedia,
  PIECE_NETWORKS,
  type Piece,
  parseLoteCommand,
  parseLotesSnapshot,
  parsePieceContent,
  parsePieceMedia,
  parsePieceSchedule,
  pendingParts,
  scheduleInstant,
  withMediaVersion,
} from "../src/index.ts"

const SCHEDULE = { date: "2026-12-31", time: "09:30", timeZone: "America/Lima" }
const IMAGE = { id: "img-1", type: "image", mime: "image/png", width: 1080, height: 1350 }
const VIDEO = { ...IMAGE, type: "video", mime: "video/mp4", durationMs: 15_000 }
const CONTENT = {
  network: "linkedin",
  format: "post",
  text: "Hola",
  hashtags: ["#lima"],
  media: [IMAGE],
  schedule: SCHEDULE,
}
const EVIDENCE = { text: "Publicada", link: "https://www.facebook.com/x/posts/1" }
const LOTE = { id: "l", clientId: "c", threadId: "main" }
const PIECE = { ...CONTENT, id: "p", loteId: "l", clientId: "c", revision: 1, status: "draft" }

describe("piece content", () => {
  it("keeps the date, the hour and the time zone as they were chosen", () => {
    expect(parsePieceContent({ ...CONTENT, extra: 1 })).toEqual({ ok: true, value: CONTENT })
  })

  it("adds the missing # to a hashtag", () => {
    expect(parsePieceContent({ ...CONTENT, hashtags: [" formación ", "#lima"] })).toMatchObject({
      value: { hashtags: ["#formación", "#lima"] },
    })
  })

  it.each([
    ["not an object", null],
    ["unknown network", { ...CONTENT, network: "x" }],
    ["unknown format", { ...CONTENT, format: "Post 1:1" }],
    ["missing text", { ...CONTENT, text: undefined }],
    ["long text", { ...CONTENT, text: "x".repeat(LOTE_LIMITS.textLength + 1) }],
    ["hashtag of two words", { ...CONTENT, hashtags: ["dos palabras"] }],
    ["empty hashtag", { ...CONTENT, hashtags: ["#"] }],
    ["missing media", { ...CONTENT, media: undefined }],
    ["bad schedule", { ...CONTENT, schedule: null }],
  ])("refuses %s", (_name, input) => {
    expect(parsePieceContent(input).ok).toBe(false)
  })
})

describe("the media a piece needs", () => {
  it("is optional only in a post of Facebook or LinkedIn", () => {
    const post = PIECE_NETWORKS.filter(
      (network) => !lacksMedia({ network, format: "post", media: [] }),
    )
    expect(post).toEqual(["facebook", "linkedin"])
    for (const format of ["carousel", "story", "video"] as const) {
      expect(lacksMedia({ network: "facebook", format, media: [] })).toBe(true)
    }
  })

  it("does not reject a stored piece that was approved without it", () => {
    const old = { ...PIECE, network: "instagram", media: [], status: "scheduled" }
    expect(parseLotesSnapshot({ lotes: [LOTE], pieces: [old] })).toEqual({
      ok: true,
      value: { lotes: [LOTE], pieces: [old] },
    })
  })
})

describe("the approved parts of a piece", () => {
  const instagram = { ...PIECE, network: "instagram" } as Piece

  it("counts a piece approved before the record as approved in full", () => {
    expect(approvedPartsOf({ status: "draft" })).toEqual([])
    for (const status of ["approved", "scheduled", "failed"] as const) {
      expect(approvedPartsOf({ status })).toEqual(["text", "media"])
    }
  })

  it("says what is still pending", () => {
    expect(pendingParts(instagram)).toEqual(["text", "media"])
    expect(pendingParts({ ...instagram, approvedParts: ["text"] })).toEqual(["media"])
    expect(pendingParts({ ...instagram, approvedParts: ["text", "media"], media: [] })).toEqual([
      "media",
    ])
    const text = { ...instagram, network: "facebook", media: [] } as const
    expect(pendingParts(text)).toEqual(["text"])
    expect(pendingParts({ ...text, approvedParts: ["text"] })).toEqual([])
  })

  it("keeps only the approval of a part that did not change", () => {
    const whole = { ...instagram, approvedParts: ["text", "media"] } as const
    const [image] = whole.media
    if (image === undefined) throw new Error("missing image")
    const same = structuredClone(whole)
    expect(keptApprovals(whole, { ...same, schedule: { ...SCHEDULE, time: "10:00" } })).toEqual([
      "text",
      "media",
    ])
    expect(keptApprovals(whole, { ...same, media: [{ ...image, versions: [image] }] })).toEqual([
      "text",
      "media",
    ])
    expect(keptApprovals(whole, { ...same, text: "Otro" })).toEqual(["media"])
    expect(keptApprovals(whole, { ...same, hashtags: [] })).toEqual(["media"])
    expect(keptApprovals(whole, { ...same, media: [{ ...image, id: "img-2" }] })).toEqual(["text"])
    expect(keptApprovals(whole, { ...same, network: "facebook" })).toEqual([])
    expect(keptApprovals(whole, { ...same, format: "story" })).toEqual([])
    const second = { ...image, id: "img-2" }
    const slides = { ...whole, media: [image, second] }
    expect(keptApprovals(slides, { ...slides, media: [second, image] })).toEqual(["text"])
  })

  it("reads the record strictly", () => {
    const read = (approvedParts: unknown) =>
      parseLotesSnapshot({ lotes: [LOTE], pieces: [{ ...PIECE, approvedParts }] })
    expect(read(["text"])).toMatchObject({ value: { pieces: [{ approvedParts: ["text"] }] } })
    for (const bad of ["text", ["date"], ["text", "text"], null, { text: true }]) {
      expect(read(bad).ok).toBe(false)
    }
  })
})

describe("piece media", () => {
  it("keeps the lote where a reused file was created", () => {
    const media = { ...VIDEO, loteId: "l" }
    expect(parsePieceMedia(media)).toEqual({ ok: true, value: media })
    expect(parsePieceMedia({ ...media, loteId: "../x" }).ok).toBe(false)
  })

  it("keeps the versions of a file and checks each one", () => {
    const old = { ...IMAGE, id: "old" }
    const media = { ...IMAGE, versions: [old] }
    expect(parsePieceMedia(media)).toEqual({ ok: true, value: media })
    expect(parsePieceMedia({ ...IMAGE, versions: [] })).toEqual({ ok: true, value: IMAGE })
    expect(parsePieceMedia({ ...IMAGE, versions: [{ ...old, id: "../x" }] })).toMatchObject({
      ok: false,
      field: "versions[0]",
    })
  })

  it("swaps a version without losing any or repeating one", () => {
    const [a, b, c] = ["a", "b", "c"].map(
      (id) => ({ ...IMAGE, id, type: "image", mime: "image/png" }) as const,
    )
    if (a === undefined || b === undefined || c === undefined) throw new Error("missing")
    expect(withMediaVersion([{ ...a, versions: [b, c] }], 0, c)).toEqual([
      { ...c, versions: [a, b] },
    ])
    expect(withMediaVersion([a], 0, a)).toEqual([a])
  })

  it("accepts an image and a video", () => {
    expect(parsePieceMedia(IMAGE)).toEqual({ ok: true, value: IMAGE })
    expect(parsePieceMedia(VIDEO)).toEqual({ ok: true, value: VIDEO })
  })

  it.each([
    ["a path as id", { ...IMAGE, id: "../secret" }],
    ["an absolute path as id", { ...IMAGE, id: "C:\\secret.png" }],
    ["another mime", { ...IMAGE, mime: "text/html" }],
    ["an inherited key as mime", { ...IMAGE, mime: "toString" }],
    ["a type that is not the mime's", { ...IMAGE, type: "video" }],
    ["no size", { ...IMAGE, width: 0 }],
    ["an image with duration", { ...IMAGE, durationMs: 1 }],
    ["a video without duration", { ...VIDEO, durationMs: undefined }],
  ])("refuses %s", (_name, input) => {
    expect(parsePieceMedia(input).ok).toBe(false)
  })
})

describe("piece schedule", () => {
  it.each([
    ["a day that does not exist", { ...SCHEDULE, date: "2026-02-30" }],
    ["an hour that does not exist", { ...SCHEDULE, time: "24:00" }],
    ["an unknown zone", { ...SCHEDULE, timeZone: "America/Atlantis" }],
    ["an offset instead of a zone", { ...SCHEDULE, timeZone: "-05:00" }],
  ])("refuses %s", (_name, input) => {
    expect(parsePieceSchedule(input).ok).toBe(false)
  })

  it.each([
    ["2026-12-31", "09:30", "America/Lima", "2026-12-31T14:30:00.000Z"],
    ["2026-07-01", "09:00", "Europe/Madrid", "2026-07-01T07:00:00.000Z"],
    ["2026-03-29", "03:00", "Europe/Madrid", "2026-03-29T01:00:00.000Z"],
    ["2026-10-25", "02:30", "Europe/Madrid", "2026-10-25T00:30:00.000Z"],
    ["2027-01-01", "00:00", "Pacific/Kiritimati", "2026-12-31T10:00:00.000Z"],
  ])("finds the instant of %s %s in %s", (date, time, timeZone, instant) => {
    const found = scheduleInstant({ date, time, timeZone })
    expect(new Date(found as number).toISOString()).toBe(instant)
  })

  it("has no instant for an hour skipped by the clock change", () => {
    const skipped = { date: "2026-03-29", time: "02:30", timeZone: "Europe/Madrid" }
    expect(scheduleInstant(skipped)).toBeUndefined()
  })
})

describe("parseLoteCommand", () => {
  const target = { pieceId: "p", revision: 1 }

  it.each([
    [{ kind: "create", clientId: "c", pieces: [CONTENT] }],
    [{ kind: "create", clientId: "c", threadId: "main", pieces: [CONTENT] }],
    [{ kind: "create", clientId: "c", pieces: [{ ...CONTENT, textApproved: true }] }],
    [{ kind: "edit", ...target, content: CONTENT }],
    [{ kind: "approve_text", ...target }],
    [{ kind: "approve", ...target }],
    [{ kind: "schedule", ...target, schedule: SCHEDULE }],
    [{ kind: "publish", ...target, outcome: "published", evidence: EVIDENCE }],
    [{ kind: "doubt", ...target, failure: "No se sabe" }],
    [{ kind: "resolve", ...target, outcome: "failed" }],
    [{ kind: "fail", ...target, failure: "Sin conexión" }],
  ])("accepts %j", (command) => {
    expect(parseLoteCommand(command)).toEqual({ ok: true, value: command })
  })

  it.each([
    ["an unknown kind", { kind: "delete", ...target }],
    ["an empty lote", { kind: "create", clientId: "c", pieces: [] }],
    ["a lote without client", { kind: "create", pieces: [CONTENT] }],
    ["a bad thread", { kind: "create", clientId: "c", threadId: "../x", pieces: [CONTENT] }],
    ["no revision", { kind: "approve", pieceId: "p" }],
    ["no date", { kind: "schedule", ...target }],
    ["a result without evidence", { kind: "publish", ...target, outcome: "published" }],
    [
      "a link that is not of Meta",
      {
        kind: "publish",
        ...target,
        outcome: "published",
        evidence: { ...EVIDENCE, link: "https://www.facebook.com.evil.example/x" },
      },
    ],
    ["an unknown resolution", { kind: "resolve", ...target, outcome: "draft" }],
    ["no reason", { kind: "fail", ...target, failure: " " }],
  ])("refuses %s", (_name, command) => {
    expect(parseLoteCommand(command).ok).toBe(false)
  })
})

describe("the field of a refusal", () => {
  const create = (piece: object) => ({ kind: "create", clientId: "c", pieces: [CONTENT, piece] })

  it.each([
    ["pieces", { kind: "create", clientId: "c", pieces: [] }],
    ["pieces[1].format", create({ ...CONTENT, format: "x" })],
    ["pieces[1].hashtags[0]", create({ ...CONTENT, hashtags: ["dos palabras"] })],
    ["pieces[1].schedule.time", create({ ...CONTENT, schedule: { ...SCHEDULE, time: "24:00" } })],
    ["pieces[1].textApproved", create({ ...CONTENT, textApproved: "yes" })],
    ["content.text", { kind: "edit", pieceId: "p", revision: 1, content: { ...CONTENT, text: 1 } }],
    ["revision", { kind: "approve", pieceId: "p" }],
  ])("is %s", (field, command) => {
    expect(parseLoteCommand(command)).toMatchObject({ ok: false, field })
  })
})

describe("parseLotesSnapshot", () => {
  it("accepts pieces that match their lote and client", () => {
    const snapshot = { lotes: [LOTE], pieces: [PIECE] }
    expect(parseLotesSnapshot(snapshot)).toEqual({ ok: true, value: snapshot })
  })

  it("keeps the evidence, and the pieces published before there was one", () => {
    const pieces = [
      { ...PIECE, status: "published" },
      { ...PIECE, id: "q", status: "scheduled_in_meta", evidence: EVIDENCE },
      { ...PIECE, id: "r", status: "doubtful", failure: "No se sabe" },
    ]
    expect(parseLotesSnapshot({ lotes: [LOTE], pieces })).toEqual({
      ok: true,
      value: { lotes: [LOTE], pieces },
    })
  })

  it.each([
    ["a repeated lote", { lotes: [LOTE, LOTE], pieces: [] }],
    ["a repeated piece", { lotes: [LOTE], pieces: [PIECE, PIECE] }],
    ["a piece without lote", { lotes: [], pieces: [PIECE] }],
    ["a piece of another client", { lotes: [LOTE], pieces: [{ ...PIECE, clientId: "d" }] }],
    [
      "a scheduled piece without date",
      { lotes: [LOTE], pieces: [{ ...PIECE, status: "scheduled", schedule: undefined }] },
    ],
    [
      "a piece scheduled in Meta without evidence",
      { lotes: [LOTE], pieces: [{ ...PIECE, status: "scheduled_in_meta" }] },
    ],
    ["a doubt without reason", { lotes: [LOTE], pieces: [{ ...PIECE, status: "doubtful" }] }],
    ["a failure without reason", { lotes: [LOTE], pieces: [{ ...PIECE, status: "failed" }] }],
  ])("refuses %s", (_name, snapshot) => {
    expect(parseLotesSnapshot(snapshot).ok).toBe(false)
  })
})
