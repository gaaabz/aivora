import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { ApproveDrafts, ApproveDraftsList, DraftFailures } from "../src/calendario/approve-drafts"
import {
  approveDrafts,
  draftsInPeriod,
  draftsLabel,
  leftOutLabel,
} from "../src/calendario/approve-drafts-model"
import { DECEMBER, EVENTS, eventOf, piece, renderCalendar } from "./lotes-fixture"

const ids = (events: readonly { readonly id: string }[]) => events.map((event) => event.id)

describe("approve drafts model", () => {
  it("labels the action like the design", () => {
    expect(draftsLabel(1)).toBe("Aprobar 1 borrador")
    expect(draftsLabel(3)).toBe("Aprobar 3 borradores")
  })

  it("collects only the dated drafts of the visible period", () => {
    expect(ids(draftsInPeriod("mes", DECEMBER, EVENTS))).toEqual(["gift"])
    expect(ids(draftsInPeriod("lista", new Date(2027, 0, 1), EVENTS))).toEqual(["new-year"])
    expect(ids(draftsInPeriod("dia", new Date(2026, 11, 17), EVENTS))).toEqual(["gift"])
    expect(ids(draftsInPeriod("dia", new Date(2026, 11, 16), EVENTS))).toEqual([])
  })

  it("covers a week that crosses the year", () => {
    expect(ids(draftsInPeriod("semana", new Date(2026, 11, 28), EVENTS))).toEqual(["new-year"])
  })

  it("goes on after a failure and says which draft failed and why", async () => {
    const drafts = [eventOf({ id: "a", text: "Uno" }), eventOf({ id: "b", text: "Dos" })]
    const approve = vi.fn(async (event: { readonly id: string }) =>
      event.id === "a" ? "La fecha debe estar en el futuro." : undefined,
    )
    await expect(approveDrafts(drafts, approve)).resolves.toEqual([
      { id: "a", title: "Uno", message: "La fecha debe estar en el futuro." },
    ])
    expect(approve).toHaveBeenCalledTimes(2)
  })
})

describe("approve drafts action", () => {
  it("shows the action with the period's drafts in the calendar", () => {
    const pieces = [piece({ network: "facebook" }), piece({ id: "p2" })]
    const html = renderCalendar({ initialAnchor: DECEMBER }, { status: "ready", lotes: [], pieces })
    expect(html).toContain("Aprobar 1 borrador")
    expect(html).toContain('aria-haspopup="dialog"')
    expect(leftOutLabel(1)).toContain("1 pieza queda fuera")
    expect(leftOutLabel(2)).toContain("2 piezas quedan fuera")
  })

  it("hides the action when every draft lacks its media", () => {
    const html = renderToStaticMarkup(
      createElement(ApproveDrafts, { drafts: [eventOf()], onApprove: async () => [] }),
    )
    expect(html).toBe("")
  })

  it("hides the action when the period has no drafts", () => {
    const html = renderToStaticMarkup(
      createElement(ApproveDrafts, { drafts: [], onApprove: async () => [] }),
    )
    expect(html).toBe("")
  })

  it("lists each draft with its client, day and time in the confirmation", () => {
    const html = renderToStaticMarkup(createElement(ApproveDraftsList, { drafts: [eventOf()] }))
    for (const text of ["Pack regalo", "17 dic · ", "10:00", "Café Andino", ">Borrador<"]) {
      expect(html).toContain(text)
    }
  })

  it("lists the failures by piece", () => {
    const failures = [{ id: "a", title: "Uno", message: "Sin conexión." }]
    const html = renderToStaticMarkup(createElement(DraftFailures, { failures }))
    expect(html).toContain('role="alert"')
    expect(html).toContain("Uno")
    expect(html).toContain("Sin conexión.")
  })
})
