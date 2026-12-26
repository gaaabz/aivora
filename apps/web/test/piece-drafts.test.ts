import { LOTE_LIMITS, type LotesOutcome } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  addTag,
  draftAfterSave,
  draftContent,
  editDraft,
  isOutdated,
  keepDraft,
  normalizeTag,
  type PieceDraft,
  pieceFields,
  saveDraft,
} from "../src/lotes/piece-drafts"
import { at, piece } from "./lotes-fixture"

const PIECE = piece({ hashtags: ["#lima"] })

function draftOf(fields: Omit<PieceDraft, "revision">): PieceDraft {
  return { revision: 1, ...fields }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"))
})
afterEach(() => {
  vi.useRealTimers()
})

describe("unsaved changes of a piece", () => {
  it("keeps only what differs, and disappears when nothing does", () => {
    const draft = editDraft(PIECE, undefined, { text: "Nuevo" })
    expect(draft).toEqual({ revision: 1, text: "Nuevo" })
    expect(editDraft(PIECE, draft, { hashtags: [] })).toEqual({
      revision: 1,
      text: "Nuevo",
      hashtags: [],
    })
    expect(editDraft(PIECE, draft, { text: PIECE.text })).toBeUndefined()
  })

  it("keeps a hashtag that is still being typed", () => {
    expect(editDraft(PIECE, undefined, { tag: "caf" })).toEqual({ revision: 1, tag: "caf" })
  })

  it("is outdated when the piece has a newer revision, and keeps the typed text", () => {
    const draft = draftOf({ text: "Lo mío" })
    const newer = piece({ revision: 2, text: "Del agente", hashtags: ["#cusco"] })
    expect(isOutdated(PIECE, draft)).toBe(false)
    expect(isOutdated(newer, draft)).toBe(true)
    expect(pieceFields(newer, draft).text).toBe("Lo mío")
    const kept = keepDraft(newer, draft)
    expect(kept).toEqual({ revision: 2, text: "Lo mío" })
    expect(pieceFields(newer, kept).hashtags).toEqual(["#cusco"])
  })

  it("normalizes hashtags and leaves out repeated ones", () => {
    expect(normalizeTag(" web dev,")).toBe("#webdev")
    expect(normalizeTag("#")).toBeNull()
    expect(addTag(["#Lima"], "lima")).toEqual(["#Lima"])
    expect(addTag(["#Lima"], "café")).toEqual(["#Lima", "#café"])
  })
})

describe("saving the changes", () => {
  it("includes the pending hashtag and leaves the rest of the piece alone", () => {
    expect(draftContent(PIECE, draftOf({ text: "Nuevo", tag: "cusco" }))).toEqual({
      content: {
        network: PIECE.network,
        format: PIECE.format,
        media: [],
        text: "Nuevo",
        hashtags: ["#lima", "#cusco"],
        schedule: PIECE.schedule,
      },
    })
  })

  it("asks for the missing half of a date and refuses a past one", () => {
    const undated = piece({ schedule: undefined })
    expect(draftContent(undated, draftOf({ date: "2026-12-20" }))).toHaveProperty("problem")
    expect(draftContent(undated, draftOf({ time: "09:00" }))).toHaveProperty("problem")
    expect(draftContent(PIECE, draftOf({ date: "2026-12-01" }))).toEqual({
      problem: "La fecha debe estar en el futuro.",
    })
  })

  it("lets the text change when the saved date is already past", () => {
    const past = piece({ schedule: at("2026-12-01") })
    expect(draftContent(past, draftOf({ text: "Nuevo" }))).toHaveProperty("content")
  })

  it("does not drop a hashtag over the limit in silence", () => {
    const hashtags = Array.from({ length: LOTE_LIMITS.hashtags }, (_, index) => `#t${index}`)
    expect(draftContent(piece({ hashtags }), draftOf({ tag: "otro" }))).toHaveProperty("problem")
  })

  it("sends the revision the person was editing and answers why it was refused", async () => {
    const change = vi.fn(
      async (): Promise<LotesOutcome> => ({
        ok: false,
        refusal: { code: "stale_revision", message: "La pieza cambió." },
      }),
    )
    await expect(saveDraft(change, PIECE, draftOf({ text: "Nuevo" }))).resolves.toEqual({
      problem: "La pieza cambió.",
    })
    expect(change).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "edit", pieceId: "p1", revision: 1 }),
    )
  })

  it("keeps what was typed while the previous change was being saved", () => {
    const sent = draftOf({ text: "Uno" })
    const saved = piece({ revision: 2, text: "Uno", hashtags: ["#lima"] })
    expect(draftAfterSave(PIECE, sent, sent, saved)).toBeUndefined()
    expect(draftAfterSave(PIECE, sent, draftOf({ text: "Uno y dos" }), saved)).toEqual({
      revision: 2,
      text: "Uno y dos",
    })
    expect(draftAfterSave(PIECE, sent, undefined, saved)).toEqual({
      revision: 2,
      text: PIECE.text,
    })
  })
})
