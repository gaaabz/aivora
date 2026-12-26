import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { MISSING_MEDIA_MESSAGE, type Piece } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { CalendarEvent } from "../src/calendario/calendar-model"
import {
  detailEscapeListener,
  detailSheetHandlers,
  type FocusRoot,
  focusOpeningEvent,
  PublicationDetail,
  PublicationDetailBody,
  type PublicationDetailBodyProps,
} from "../src/calendario/publication-detail"
import { approveLabel, detailChars, detailWhen } from "../src/calendario/publication-detail-model"
import { ScheduleEditor, type ScheduleEditorProps } from "../src/calendario/schedule-editor"
import { Sheet } from "../src/components/ui/sheet"
import { at, eventOf, renderCalendar } from "./lotes-fixture"

function textEvent(overrides: Partial<Piece> = {}): CalendarEvent {
  return eventOf({ network: "facebook", ...overrides })
}

function props(overrides: Partial<PublicationDetailBodyProps> = {}): PublicationDetailBodyProps {
  return {
    event: eventOf(),
    busy: false,
    error: undefined,
    onApprove: () => undefined,
    onReschedule: () => undefined,
    onAskAgent: () => undefined,
    ...overrides,
  }
}

function body(event: CalendarEvent, overrides: Partial<PublicationDetailBodyProps> = {}): string {
  return renderToStaticMarkup(
    createElement(
      Sheet,
      { open: true },
      createElement(PublicationDetailBody, props({ event, ...overrides })),
    ),
  )
}

function editor(overrides: Partial<ScheduleEditorProps> = {}): string {
  return renderToStaticMarkup(
    createElement(ScheduleEditor, {
      status: "draft",
      schedule: at("2099-12-17"),
      busy: false,
      initialOpen: true,
      onSave: () => undefined,
      ...overrides,
    }),
  )
}

describe("publication detail model", () => {
  it("formats the date and the characters allowed by each network", () => {
    expect(detailWhen("2026-12-01")).toBe("Mar 1 dic 2026")
    expect(detailWhen("2027-01-01")).toBe("Vie 1 ene 2027")
    expect(detailChars(eventOf())).toBe("11 / 2200")
    expect(detailChars(eventOf({ network: "linkedin" }))).toBe("11 / 3000")
  })

  it("offers only the step that the piece admits", () => {
    const eventOf = textEvent
    expect(approveLabel(eventOf())).toBe("Aprobar y programar")
    expect(approveLabel(eventOf({ schedule: undefined }))).toBe("Aprobar")
    expect(approveLabel(eventOf({ status: "failed" }))).toBe("Confirmar y programar")
    expect(approveLabel(eventOf({ approvedParts: ["text", "media"] }))).toBe(
      "Aprobar fecha y programar",
    )
    expect(approveLabel(eventOf({ status: "approved" }))).toBe("Programar")
    expect(approveLabel(eventOf({ status: "approved", schedule: undefined }))).toBeUndefined()
    expect(approveLabel(eventOf({ status: "scheduled" }))).toBeUndefined()
    expect(approveLabel(eventOf({ status: "published" }))).toBeUndefined()
  })

  it("does not offer to approve or schedule a piece without the media it needs", () => {
    expect(approveLabel(eventOf())).toBeUndefined()
    expect(approveLabel(eventOf({ status: "approved" }))).toBeUndefined()
    const html = body(eventOf({ status: "scheduled" }))
    expect(html).toContain(MISSING_MEDIA_MESSAGE)
    expect(html).not.toContain("Cambiar fecha")
    expect(body(eventOf({ status: "published" }))).not.toContain(MISSING_MEDIA_MESSAGE)
  })
})

describe("schedule editor", () => {
  it("starts closed and names the action by whether there is a date", () => {
    expect(editor({ initialOpen: false })).toContain("Cambiar fecha")
    expect(editor({ initialOpen: false, schedule: undefined })).toContain("Elegir fecha")
  })

  it("asks to confirm when the piece will be scheduled again", () => {
    expect(editor({ status: "scheduled" })).toContain("Confirmar y programar")
    expect(editor({ status: "approved" })).toContain("Confirmar y programar")
    expect(editor({ status: "draft" })).toContain("Guardar fecha")
  })

  it("shows the saved time and does not save an unchanged date", () => {
    const html = editor()
    expect(html).toContain('value="10:00"')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Guardar fecha</)
  })
})

describe("publication detail sheet", () => {
  it("renders the copy, network, date, status and actions of a draft", () => {
    const html = body(textEvent({ hashtags: ["#cafe"] }))
    for (const text of [
      "Facebook",
      "Pack regalo",
      "Borrador",
      "Jue 17 dic 2026",
      "10:00",
      "America/Lima",
      "Café Andino",
      "#cafe",
      "Cambiar fecha",
      "Pedir un cambio",
      "Aprobar y programar",
    ]) {
      expect(html).toContain(text)
    }
    expect(html).toContain('aria-label="Cerrar"')
    expect(html).toContain("aspect-ratio:1 / 1")
  })

  it("offers no change through a conversation that is not there", () => {
    expect(body(eventOf(), { onAskAgent: undefined })).not.toContain("Pedir un cambio")
  })

  it("says that a piece has no date and why it failed", () => {
    expect(body(eventOf({ schedule: undefined }))).toContain("Sin fecha")
    expect(body(eventOf({ status: "failed", failure: "Token vencido." }))).toContain(
      "Token vencido.",
    )
  })

  it("offers no change on a published piece", () => {
    const html = body(eventOf({ status: "published" }))
    expect(html).toContain("Publicada")
    expect(html).not.toContain("Aprobar")
    expect(html).not.toContain("Cambiar fecha")
  })

  it("shows the refusal next to the saved status and blocks the actions while saving", () => {
    const failed = body(eventOf(), { error: "La fecha debe estar en el futuro." })
    expect(failed).toContain('role="alert"')
    expect(failed).toContain("La fecha debe estar en el futuro.")
    expect(failed).toContain("Borrador")
    expect(body(textEvent(), { busy: true })).toMatch(/<button[^>]*disabled=""[^>]*>Guardando…</)
  })

  it("Escape, a click outside and Cerrar close it and focus returns to the trigger", () => {
    const calls: string[] = []
    const handlers = detailSheetHandlers(
      () => calls.push("close"),
      () => calls.push("focus trigger"),
    )
    handlers.onOpenChange(true)
    expect(calls).toEqual([])
    handlers.onOpenChange(false)
    let prevented = false
    handlers.onCloseAutoFocus({
      preventDefault: () => {
        prevented = true
      },
    } as Event)
    expect(prevented).toBe(true)
    expect(calls).toEqual(["close", "focus trigger"])
  })

  it("Escape closes it whether the focus is inside or outside the detail", () => {
    let closed = 0
    const listener = detailEscapeListener(() => {
      closed += 1
    })
    const keydown = (key: string, target: string) => {
      let prevented = false
      listener({
        key,
        target,
        preventDefault: () => {
          prevented = true
        },
      } as unknown as KeyboardEvent)
      return prevented
    }
    expect(keydown("Enter", "detail")).toBe(false)
    expect(closed).toBe(0)
    expect(keydown("Escape", "detail")).toBe(true)
    expect(keydown("Escape", "body")).toBe(true)
    expect(closed).toBe(2)
    const view = readFileSync(
      fileURLToPath(new URL("../src/calendario/calendar-view.tsx", import.meta.url)),
      "utf8",
    )
    expect(view).toContain('document.addEventListener("keydown", onKeyDown, true)')
    expect(view).toContain('document.removeEventListener("keydown", onKeyDown, true)')
  })

  it("after closing, document.activeElement is the event that opened it", () => {
    const opener = eventOf()
    const doc: { activeElement: string } & FocusRoot = {
      activeElement: "body",
      querySelector: (selector) => {
        const match = /data-event-id="([^"]+)"/.exec(selector)
        if (!selector.includes('[data-slot-name="calendar-event"]') || match === null) return null
        const id = match[1]
        if (id !== opener.id) return null
        return {
          focus: () => {
            doc.activeElement = `calendar-event:${id}`
          },
        }
      },
    }
    expect(focusOpeningEvent(doc, null)).toBe(false)
    expect(doc.activeElement).toBe("body")
    expect(focusOpeningEvent(doc, "missing")).toBe(false)
    expect(doc.activeElement).toBe("body")
    expect(focusOpeningEvent(doc, opener.id)).toBe(true)
    expect(doc.activeElement).toBe(`calendar-event:${opener.id}`)
  })

  it("stays closed until an event is selected", () => {
    const html = renderToStaticMarkup(
      createElement(PublicationDetail, {
        event: null,
        onApprove: async () => undefined,
        onReschedule: async () => undefined,
        onAskAgent: () => undefined,
        onClose: () => undefined,
        onReturnFocus: () => undefined,
      }),
    )
    expect(html).toBe("")
    expect(renderCalendar()).not.toContain("publication-detail")
  })

  it("uses no emoji and no remote assets", () => {
    for (const file of [
      "publication-detail.tsx",
      "publication-detail-model.ts",
      "schedule-editor.tsx",
    ]) {
      const source = readFileSync(
        fileURLToPath(new URL(`../src/calendario/${file}`, import.meta.url)),
        "utf8",
      )
      expect(source).not.toMatch(/https?:\/\//)
      expect(source).not.toMatch(/\p{Extended_Pictographic}/u)
    }
  })
})
