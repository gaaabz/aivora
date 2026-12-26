import type { Lote, Piece } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import { askableThread } from "../src/calendario/content-view"

const LOTES: readonly Lote[] = [{ id: "lote-1", clientId: "client-1", threadId: "new-1" }]
const PIECE: Piece = {
  id: "piece-1",
  loteId: "lote-1",
  clientId: "client-1",
  revision: 1,
  status: "draft",
  network: "instagram",
  format: "post",
  text: "Hola",
  hashtags: [],
  media: [],
}

describe("askableThread", () => {
  it("answers the conversation that made the piece", () => {
    expect(askableThread(PIECE, LOTES, [{ id: "new-1" }])).toBe("new-1")
    expect(askableThread(PIECE, LOTES, undefined)).toBe("new-1")
  })

  it("answers nothing when the conversation is gone or the piece is already out", () => {
    expect(askableThread(PIECE, LOTES, [{ id: "new-2" }])).toBeUndefined()
    expect(askableThread(PIECE, [], [{ id: "new-1" }])).toBeUndefined()
    expect(
      askableThread({ ...PIECE, status: "published" }, LOTES, [{ id: "new-1" }]),
    ).toBeUndefined()
  })
})
