import { describe, expect, it } from "vitest"

import { draftsInPeriod } from "../src/calendario/approve-drafts-model"
import { boardColumns, captionRest } from "../src/calendario/views/board-model"
import { DECEMBER, EVENTS, eventOf, PIECES, piece, renderCalendar } from "./lotes-fixture"

describe("boardColumns", () => {
  it("puts every piece in one column, with the last published first", () => {
    const columns = boardColumns([
      eventOf({ id: "a", status: "published" }),
      eventOf({ id: "b", status: "failed" }),
      eventOf({ id: "c", status: "approved" }),
      eventOf({ id: "d", status: "doubtful" }),
      eventOf({ id: "e", status: "scheduled_in_meta" }),
      eventOf({ id: "f", status: "published" }),
      eventOf({ id: "g" }),
    ])
    expect(columns.map(({ label, events }) => [label, events.map(({ id }) => id)])).toEqual([
      ["Borradores", ["b", "g"]],
      ["Programadas", ["c", "d", "e"]],
      ["Publicadas", ["f", "a"]],
    ])
  })

  it("does not repeat the title in the text of the card", () => {
    expect(captionRest(eventOf({ text: "\nTítulo\n\nEl resto" }))).toBe("El resto")
    expect(captionRest(eventOf({ text: "Título" }))).toBe("")
  })
})

describe("the board in the calendar", () => {
  it("approves the drafts of any date, also without one, and never the failed ones", () => {
    const drafts = draftsInPeriod("tablero", DECEMBER, EVENTS)
    expect(drafts.map(({ id }) => id).sort()).toEqual(["gift", "idea", "new-year"])
  })

  it("shows the columns without the period controls nor a second list of undated pieces", () => {
    const html = renderCalendar(
      { initialView: "tablero", initialAnchor: DECEMBER },
      {
        status: "ready",
        lotes: [],
        pieces: [...PIECES, piece({ id: "text", network: "facebook" })],
      },
    )
    for (const text of ["Borradores", "Programadas", "Publicadas", "Aprobar todo", "Sin fecha"]) {
      expect(html).toContain(text)
    }
    expect(html).toContain('title="Filtrar Instagram"')
    expect(html).not.toContain(">Hoy<")
    expect(html).not.toContain("Sin programar · 1")
  })
})
