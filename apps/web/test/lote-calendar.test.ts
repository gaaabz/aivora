import { describe, expect, it } from "vitest"

import {
  calendarDays,
  calendarTitle,
  datedPieces,
  networkCounts,
} from "../src/chat/lote-calendar-model"
import { at, piece } from "./lotes-fixture"

const PIECES = [
  piece({ id: "late", schedule: at("2027-01-05") }),
  piece({ id: "none", schedule: undefined }),
  piece({ id: "early", network: "linkedin", schedule: at("2026-12-22", "09:00") }),
  piece({ id: "noon", schedule: at("2026-12-22", "12:00") }),
]

describe("the calendar strip of a lote", () => {
  it("keeps the pieces with a date, in order", () => {
    expect(datedPieces(PIECES).map(({ id }) => id)).toEqual(["early", "noon", "late"])
  })

  it("draws only the whole weeks that have pieces", () => {
    const days = calendarDays(datedPieces(PIECES))
    expect(days).toHaveLength(14)
    expect(days[0]).toEqual(new Date(2026, 11, 21))
    expect(days[7]).toEqual(new Date(2027, 0, 4))
  })

  it("names the period and counts each network", () => {
    const dated = datedPieces(PIECES)
    expect(calendarTitle(dated.slice(0, 2))).toBe("Diciembre 2026 · 2 publicaciones")
    expect(calendarTitle(dated)).toContain("3 publicaciones")
    expect(networkCounts(dated)).toEqual([
      ["linkedin", 1],
      ["instagram", 2],
    ])
  })
})
