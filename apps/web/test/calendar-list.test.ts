import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { listRows } from "../src/calendario/views/list-model"
import { ListView } from "../src/calendario/views/list-view"
import type { CalendarBodyProps } from "../src/calendario/views/view-props"
import { DECEMBER, EVENTS } from "./lotes-fixture"

function render(overrides: Partial<CalendarBodyProps> = {}): string {
  return renderToStaticMarkup(
    createElement(ListView, {
      anchor: DECEMBER,
      today: DECEMBER,
      events: EVENTS,
      selectedId: null,
      onSelect: () => undefined,
      ...overrides,
    }),
  )
}

describe("list rows", () => {
  it("lists the pieces of the month in order with their day", () => {
    expect(listRows(DECEMBER, EVENTS).map((row) => [row.dayLabel, row.event.id])).toEqual([
      ["Mar 1 dic", "blend"],
      ["Mar 1 dic", "react"],
      ["Mar 1 dic", "brand"],
      ["Jue 17 dic", "gift"],
      ["Vie 18 dic", "webinar"],
    ])
  })

  it("separates months and years", () => {
    expect(listRows(new Date(2027, 0, 31), EVENTS).map((row) => row.dayLabel)).toEqual([
      "Vie 1 ene",
    ])
    expect(listRows(new Date(2025, 11, 1), EVENTS)).toEqual([])
  })
})

describe("ListView", () => {
  it("renders the column headers, one row per piece and the five statuses", () => {
    const html = render()
    for (const header of ["Fecha", "Hora", "Pieza", "Formato", "Estado"]) {
      expect(html).toContain(`>${header}<`)
    }
    expect(html.match(/data-calendar-row/g)).toHaveLength(5)
    for (const label of ["Publicada", "Aprobada", "Programada", "Borrador", "Fallida"]) {
      expect(html).toContain(label)
    }
  })

  it("marks the selected row and exposes each piece as a focusable calendar event", () => {
    const html = render({ selectedId: "gift" })
    expect(html.match(/data-slot-name="calendar-event"/g)).toHaveLength(5)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html.match(/data-state="selected"/g)).toHaveLength(1)
  })

  it("shows the empty state of a month without pieces", () => {
    const html = render({ anchor: new Date(2027, 1, 1) })
    expect(html).toContain("Sin publicaciones este mes.")
    expect(html).not.toContain("data-calendar-row")
  })
})
