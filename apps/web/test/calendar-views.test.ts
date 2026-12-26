import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { DayView } from "../src/calendario/views/day-view"
import { MonthView } from "../src/calendario/views/month-view"
import {
  DAY_HOURS,
  dayHours,
  dayModalTitle,
  eventsAtHour,
  eventsOn,
  monthCells,
  moreLabel,
  splitChips,
  weekDays,
} from "../src/calendario/views/view-model"
import type { CalendarBodyProps } from "../src/calendario/views/view-props"
import { WeekView } from "../src/calendario/views/week-view"
import { DECEMBER, EVENTS } from "./lotes-fixture"

function day(month: number, date: number, year = 2026): Date {
  return new Date(year, month, date)
}

function props(overrides: Partial<CalendarBodyProps> = {}): CalendarBodyProps {
  return {
    anchor: DECEMBER,
    today: DECEMBER,
    events: EVENTS,
    selectedId: null,
    onSelect: () => undefined,
    ...overrides,
  }
}

function count(html: string, needle: string): number {
  return html.split(needle).length - 1
}

describe("calendar view model", () => {
  it("lays the month out from Monday with blank lead and trail cells", () => {
    const cells = monthCells(DECEMBER).map((cell) => cell.date)
    expect(cells).toHaveLength(35)
    expect(cells[0]).toBeNull()
    expect(cells[1]).toEqual(day(11, 1))
    expect(cells[31]).toEqual(day(11, 31))
    expect(cells.slice(32)).toEqual([null, null, null])
  })

  it("lists the seven days of a week that crosses the year", () => {
    const days = weekDays(day(0, 1, 2027))
    expect(days).toHaveLength(7)
    expect(days[0]).toEqual(day(11, 28))
    expect(days[6]).toEqual(day(0, 3, 2027))
  })

  it("places each piece on its own date, also at midnight of a new year", () => {
    expect(eventsOn(DECEMBER, EVENTS).map((event) => event.id)).toEqual(["blend", "react", "brand"])
    expect(eventsOn(day(0, 1, 2027), EVENTS).map((event) => event.id)).toEqual(["new-year"])
    expect(eventsOn(day(11, 31), EVENTS)).toEqual([])
    expect(eventsOn(day(0, 1), EVENTS)).toEqual([])
  })

  it("caps month cells at two chips and counts the rest", () => {
    const { shown, more } = splitChips(eventsOn(DECEMBER, EVENTS))
    expect(shown).toHaveLength(2)
    expect(more).toBe(1)
    expect(moreLabel(more)).toBe("+1 más")
    expect(dayModalTitle(DECEMBER, 4)).toBe("Mar 1 diciembre · 4 publicaciones")
  })

  it("adds the hours of the pieces outside the usual day", () => {
    expect(dayHours([])).toEqual(DAY_HOURS)
    const hours = dayHours([...eventsOn(DECEMBER, EVENTS), ...eventsOn(day(0, 1, 2027), EVENTS)])
    expect(hours[0]).toBe("00:00")
    expect(hours.at(-1)).toBe("22:00")
    expect(eventsAtHour("22:00", EVENTS).map((event) => event.id)).toEqual(["brand"])
  })
})

describe("calendar view bodies", () => {
  it("renders the month grid with weekday headers, chips and the more button", () => {
    const html = renderToStaticMarkup(createElement(MonthView, props()))
    for (const label of ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]) {
      expect(html).toContain(`>${label}</span>`)
    }
    expect(count(html, 'data-slot-name="calendar-day"')).toBe(31)
    expect(html).toContain("+1 más")
    expect(html).toContain("Nuevo blend navideño")
    expect(html).toContain('aria-label="Publicada"')
    expect(count(html, "data-today")).toBe(1)
  })

  it("marks today only in its own month", () => {
    const html = renderToStaticMarkup(createElement(MonthView, props({ today: day(0, 1, 2027) })))
    expect(html).not.toContain("data-today")
  })

  it("marks the selected event as pressed", () => {
    const html = renderToStaticMarkup(createElement(MonthView, props({ selectedId: "blend" })))
    expect(count(html, 'aria-pressed="true"')).toBe(1)
  })

  it("renders the week columns with every event of the day", () => {
    const html = renderToStaticMarkup(createElement(WeekView, props()))
    expect(html).toContain("30 nov")
    expect(html).toContain("6 dic")
    expect(count(html, 'data-slot-name="calendar-day"')).toBe(7)
    expect(count(html, 'data-slot-name="calendar-event"')).toBe(3)
  })

  it("renders day hours with status pills and the empty state", () => {
    const html = renderToStaticMarkup(createElement(DayView, props()))
    expect(count(html, 'data-slot-name="calendar-hour"')).toBe(14)
    expect(html).toContain("LinkedIn · Post")
    expect(html).toContain("Mi historia")
    expect(html).toContain(">Publicada<")
    const empty = renderToStaticMarkup(createElement(DayView, props({ anchor: day(11, 2) })))
    expect(count(empty, 'data-slot-name="calendar-hour"')).toBe(13)
    expect(empty).toContain("Sin publicaciones este día.")
  })
})
