import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  CALENDAR_VIEWS,
  calendarEvents,
  navTitles,
  periodLabel,
  shiftPeriod,
} from "../src/calendario/calendar-model"
import { AppLayout } from "../src/layout/app-layout"
import { ViewProvider } from "../src/layout/view-context"
import { CLIENTS } from "./clients-fixture"
import { DECEMBER, PIECES, piece, renderCalendar } from "./lotes-fixture"

function day(month: number, date: number, year = 2026): Date {
  return new Date(year, month, date)
}

describe("calendar events", () => {
  it("maps a saved piece, including LinkedIn, its media ratio and its hashtags", () => {
    const [event] = calendarEvents(
      [
        piece({
          network: "linkedin",
          format: "carousel",
          text: "\n Buscamos barista \nEscríbenos",
          hashtags: ["#cafe", "#empleo"],
          media: [{ id: "m1", type: "image", mime: "image/png", width: 1080, height: 1350 }],
        }),
      ],
      CLIENTS,
    )
    expect(event).toMatchObject({
      network: "linkedin",
      title: "Buscamos barista",
      format: "Carrusel · 4:5",
      aspect: "1080 / 1350",
      caption: "\n Buscamos barista \nEscríbenos\n\n#cafe #empleo",
      client: { id: "ca" },
    })
  })

  it("names a piece without text and shows odd sizes in pixels", () => {
    const [event] = calendarEvents(
      [
        piece({
          text: " ",
          media: [{ id: "m1", type: "image", mime: "image/png", width: 1023, height: 1365 }],
        }),
      ],
      [],
    )
    expect(event).toMatchObject({
      title: "Sin texto",
      format: "Post · 1023×1365",
      client: undefined,
    })
  })

  it("sorts by date and time across years and leaves pieces without date last", () => {
    const at = (id: string, date: string, time: string) =>
      piece({ id, schedule: { date, time, timeZone: "America/Lima" } })
    const events = calendarEvents(
      [
        piece({ id: "none", schedule: undefined }),
        at("next-year", "2027-01-01", "00:00"),
        at("late", "2026-12-31", "23:59"),
        at("early", "2026-12-31", "00:00"),
      ],
      CLIENTS,
    )
    expect(events.map((event) => event.id)).toEqual(["early", "late", "next-year", "none"])
  })
})

describe("period navigation", () => {
  it("labels each view like the design", () => {
    expect(periodLabel("mes", DECEMBER)).toBe("Diciembre 2026")
    expect(periodLabel("lista", DECEMBER)).toBe("Diciembre 2026")
    expect(periodLabel("dia", DECEMBER)).toBe("Mar 1 diciembre 2026")
    expect(periodLabel("semana", DECEMBER)).toBe("30 nov – 6 dic 2026")
  })

  it("moves by one day, one week or one month", () => {
    expect(shiftPeriod("dia", DECEMBER, -1)).toEqual(day(10, 30))
    expect(shiftPeriod("semana", DECEMBER, 1)).toEqual(day(11, 8))
    expect(shiftPeriod("mes", day(11, 17), 1)).toEqual(day(0, 1, 2027))
    expect(shiftPeriod("lista", DECEMBER, -1)).toEqual(day(10, 1))
    expect(periodLabel("mes", shiftPeriod("mes", DECEMBER, 1))).toBe("Enero 2027")
  })

  it("titles the arrows with the unit", () => {
    expect(navTitles("dia")).toEqual({ prev: "Día anterior", next: "Día siguiente" })
    expect(navTitles("semana")).toEqual({ prev: "Semana anterior", next: "Semana siguiente" })
    expect(navTitles("mes")).toEqual({ prev: "Mes anterior", next: "Mes siguiente" })
    expect(navTitles("lista")).toEqual({ prev: "Mes anterior", next: "Mes siguiente" })
  })

  it("offers Día · Semana · Mes · Lista · Tablero", () => {
    expect(CALENDAR_VIEWS.map((view) => view.label)).toEqual([
      "Día",
      "Semana",
      "Mes",
      "Lista",
      "Tablero",
    ])
  })
})

describe("CalendarView", () => {
  it("renders the header, the period bar and the month body by default", () => {
    const html = renderCalendar({ initialAnchor: DECEMBER })
    expect(html).toContain('data-slot-name="calendar-header"')
    expect(html).toContain(">Calendario<")
    expect(html).toContain('aria-label="Clientes del calendario: Todos los clientes"')
    expect(html).toContain("5 publicaciones · 1 borrador")
    for (const network of ["Instagram", "Facebook", "TikTok", "LinkedIn"]) {
      expect(html).toContain(`title="Filtrar ${network}"`)
    }
    for (const label of ["Día", "Semana", "Mes", "Lista"]) expect(html).toContain(`>${label}<`)
    expect(html).toContain('title="Mes anterior"')
    expect(html).toContain('title="Mes siguiente"')
    expect(html).toContain(">Diciembre 2026<")
    expect(html).toContain(">Hoy<")
    expect(html).toContain('data-calendar-view="mes"')
  })

  it("mounts one body per view and lists the pieces without date in all of them", () => {
    for (const id of ["dia", "semana", "mes", "lista"] as const) {
      const html = renderCalendar({ initialView: id, initialAnchor: DECEMBER })
      expect(html).toContain(`data-slot-name="calendar-body" data-calendar-view="${id}"`)
      expect(html).toContain("Sin programar · 1")
      expect(html).toContain("Idea sin fecha")
    }
  })

  it("keeps the grid while it loads, when it is empty and when it failed", () => {
    const state = { lotes: [], pieces: [] }
    const loading = renderCalendar({}, { ...state, status: "loading" })
    expect(loading).toContain("Cargando lotes…")
    expect(loading).not.toContain("Todavía no hay piezas")
    const empty = renderCalendar({}, { ...state, status: "ready" })
    expect(empty).toContain("Todavía no hay piezas")
    const failed = renderCalendar({}, { ...state, status: "error", error: "Sin backend." })
    expect(failed).toContain("Sin backend.")
    expect(failed).toContain("Reintentar")
    expect(failed).not.toContain("Todavía no hay piezas")
    for (const html of [loading, empty, failed]) {
      expect(html).toContain('data-slot-name="calendar-body"')
    }
  })

  it("keeps the last pieces under the error of a failed reload", () => {
    const html = renderCalendar(
      { initialAnchor: DECEMBER },
      { status: "error", lotes: [], pieces: PIECES, error: "Sin backend." },
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('data-slot-name="calendar-body"')
  })

  it("is the Contenido section of the app layout", () => {
    const html = renderToStaticMarkup(
      createElement(ViewProvider, { initialView: "contenido" }, createElement(AppLayout)),
    )
    expect(html).toContain('data-slot-name="calendar"')
    expect(html).not.toContain('data-slot-name="placeholder"')
  })
})
