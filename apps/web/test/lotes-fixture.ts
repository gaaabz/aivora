import type { Piece, PieceSchedule } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { type CalendarEvent, calendarEvents } from "../src/calendario/calendar-model"
import { CalendarView, type CalendarViewProps } from "../src/calendario/calendar-view"
import { ClientsProvider } from "../src/clients/clients-context"
import { LotesProvider } from "../src/lotes/lotes-context"
import type { LotesState } from "../src/lotes/lotes-store"
import { CLIENTS } from "./clients-fixture"

export const DECEMBER = new Date(2026, 11, 1)

export function at(date: string, time = "10:00", timeZone = "America/Lima"): PieceSchedule {
  return { date, time, timeZone }
}

export function piece(overrides: Partial<Piece> = {}): Piece {
  return {
    id: "p1",
    loteId: "l1",
    clientId: "ca",
    revision: 1,
    status: "draft",
    network: "instagram",
    format: "post",
    text: "Pack regalo",
    hashtags: [],
    media: [],
    schedule: at("2026-12-17"),
    ...overrides,
  }
}

export const PIECES: readonly Piece[] = [
  piece({
    id: "blend",
    text: "Nuevo blend navideño",
    status: "published",
    schedule: at("2026-12-01", "09:00"),
  }),
  piece({
    id: "react",
    clientId: "gd",
    text: "Tip rápido de React",
    status: "approved",
    network: "linkedin",
    schedule: at("2026-12-01", "11:00"),
  }),
  piece({
    id: "brand",
    clientId: "mp",
    text: "Mi historia",
    status: "scheduled",
    schedule: at("2026-12-01", "22:30"),
  }),
  piece({ id: "gift" }),
  piece({
    id: "webinar",
    clientId: "gd",
    text: "Webinar React",
    status: "failed",
    failure: "La red rechazó la publicación.",
    schedule: at("2026-12-18"),
  }),
  piece({ id: "new-year", text: "Horario de Año Nuevo", schedule: at("2027-01-01", "00:00") }),
  piece({ id: "idea", text: "Idea sin fecha", schedule: undefined }),
]

export const EVENTS = calendarEvents(PIECES, CLIENTS)

export function eventOf(overrides: Partial<Piece> = {}): CalendarEvent {
  const [event] = calendarEvents([piece(overrides)], CLIENTS)
  if (event === undefined) throw new Error("missing event")
  return event
}

export function renderCalendar(
  props: CalendarViewProps = {},
  lotes: LotesState = { status: "ready", lotes: [], pieces: PIECES },
): string {
  const calendar = createElement(CalendarView, props)
  return renderToStaticMarkup(
    createElement(
      ClientsProvider,
      { initialState: { status: "ready", clients: CLIENTS } },
      createElement(LotesProvider, { initialState: lotes }, calendar),
    ),
  )
}
