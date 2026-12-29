import { MISSING_MEDIA_MESSAGE, type Piece } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { ChatHeader } from "../src/chat/chat-header"
import { LoteProvider } from "../src/chat/lote-context"
import {
  FIX_DRAFT_NOTE,
  FIX_NOTE,
  FIX_UNSAVED_NOTE,
  fixPrompt,
  visualPrompt,
} from "../src/chat/lote-fix"
import {
  closeLote,
  LOTE_CLOSED,
  LOTE_EMPTY_TEXT,
  type LoteState,
  openLote,
  selectLote,
  toggleLote,
} from "../src/chat/lote-model"
import { LotePanel, LoteReport, reportTitle, savingNote } from "../src/chat/lote-panel"
import { LoteSchedule, scheduleLabel } from "../src/chat/lote-schedule"
import { NewChatProvider } from "../src/chat/new-chat-context"
import { createSessionControl } from "../src/chat/session-control"
import { AppLayout } from "../src/layout/app-layout"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { VIEWS, type View } from "../src/layout/views"
import { type DraftsState, PieceDraftsProvider } from "../src/lotes/drafts-context"
import { LotesProvider } from "../src/lotes/lotes-context"
import type { PieceReport } from "../src/lotes/piece-actions"
import { piece } from "./lotes-fixture"

const noop = (): void => undefined
const OPEN: LoteState = { open: true, selectedId: null }
const LOTE = { id: "l1", clientId: "ca", threadId: "main" }

function renderPanel(
  pieces: readonly Piece[],
  drafts: Partial<DraftsState> = {},
  state: LoteState = OPEN,
  error?: string,
): string {
  return renderToStaticMarkup(
    createElement(
      ConversationProvider,
      { initialConversationId: "main" },
      createElement(
        LotesProvider,
        {
          initialState: {
            status: error === undefined ? "ready" : "error",
            lotes: pieces.length === 0 ? [] : [LOTE],
            pieces,
            ...(error === undefined ? {} : { error }),
          },
        },
        createElement(
          PieceDraftsProvider,
          { initial: { edits: {}, requests: {}, ...drafts } },
          createElement(LoteProvider, { initial: state }, createElement(LotePanel)),
        ),
      ),
    ),
  )
}

function renderLayout(view: View, initial: LoteState): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      { initialView: view },
      createElement(LoteProvider, { initial }, createElement(AppLayout)),
    ),
  )
}

describe("the state of the panel", () => {
  it("opens, selects, closes and toggles without losing the selection", () => {
    const open = openLote(LOTE_CLOSED, "p2")
    expect(open).toEqual({ open: true, selectedId: "p2" })
    expect(closeLote(open)).toEqual({ open: false, selectedId: "p2" })
    expect(toggleLote(closeLote(open))).toEqual(open)
    expect(selectLote(open, "p3").selectedId).toBe("p3")
  })

  it("renders only in the chat and only when open", () => {
    for (const { id } of VIEWS) {
      const html = renderLayout(id, OPEN)
      expect(html.includes('data-screen-label="Lote panel"')).toBe(id === "chat")
    }
    expect(renderLayout("chat", LOTE_CLOSED)).not.toContain('data-screen-label="Lote panel"')
  })

  it("is reflected in the Barra lateral toggle", () => {
    const render = (initial: LoteState): string =>
      renderToStaticMarkup(
        createElement(
          ViewProvider,
          null,
          createElement(
            ConversationProvider,
            null,
            createElement(
              NewChatProvider,
              null,
              createElement(LoteProvider, { initial }, createElement(ChatHeader)),
            ),
          ),
        ),
      )
    const pressed = /<button(?=[^>]*aria-label="Barra lateral")(?=[^>]*aria-pressed="true")/
    expect(render(OPEN)).toMatch(pressed)
    expect(render(LOTE_CLOSED)).not.toMatch(pressed)
  })
})

describe("the panel of a stored lote", () => {
  it("lets the person edit, approve and schedule a draft", () => {
    const html = renderPanel([piece({ network: "facebook", hashtags: ["#lima"] })])
    expect(html).toContain(">Pack regalo</textarea>")
    expect(html).toContain('aria-label="Quitar #lima"')
    expect(html).toContain("Jue 17 dic 2026 · 10:00")
    expect(html).toContain('data-slot-name="piece-media"')
    expect(html).toContain('data-slot-name="lote-approve"')
    expect(html).toContain('data-slot-name="lote-program"')
    expect(html).toContain(FIX_NOTE)
    expect(html).not.toMatch(/Guardar cambios|Regenerar/)
  })

  it("offers to schedule an approved piece and says when nothing is left", () => {
    const approved = renderPanel([piece({ network: "facebook", status: "approved" })])
    expect(approved).toContain("Programar pieza")
    expect(approved).not.toContain('data-slot-name="lote-approve"')
    expect(approved).toContain(FIX_DRAFT_NOTE)
    const scheduled = renderPanel([piece({ status: "scheduled" })])
    expect(scheduled).toContain("No queda nada por programar")
    expect(scheduled).not.toContain("Programar lote")
  })

  it("says what is missing instead of approving or scheduling an unfinished piece", () => {
    for (const status of ["draft", "approved"] as const) {
      const html = renderPanel([piece({ status })])
      expect(html).toContain(MISSING_MEDIA_MESSAGE)
      expect(html).toContain("Crear gráfica")
      expect(html.includes("Aprobar texto")).toBe(status === "draft")
      expect(html).not.toMatch(/>Aprobar<|"lote-schedule"|"lote-program"|>Programar/)
    }
  })

  it("does not let a published piece be edited", () => {
    const html = renderPanel([piece({ status: "published" })])
    expect(html).toContain("Pack regalo")
    expect(html).not.toContain("<textarea")
  })

  it("shows again what was typed before closing, and warns that saving returns it to draft", () => {
    const edits = { p1: { revision: 1, text: "A medio escribir" } }
    for (const status of ["approved", "scheduled"] as const) {
      const html = renderPanel([piece({ status })], { edits, requests: { p1: "Más corto" } })
      expect(html).toContain(">A medio escribir</textarea>")
      expect(html).toContain(">Más corto</textarea>")
      expect(html).toContain("con cambios sin guardar")
      expect(html).toContain(savingNote({ status }))
      expect(html).toContain("Guardar cambios")
      expect(html).toContain(FIX_UNSAVED_NOTE)
      expect(html).not.toMatch(/Programar pieza|Programar lote/)
    }
    expect(savingNote({ status: "draft" })).toBeUndefined()
  })

  it("shows the newer version beside what the person was typing", () => {
    const html = renderPanel([piece({ revision: 2, text: "Del agente" })], {
      edits: { p1: { revision: 1, text: "Lo mío" } },
    })
    expect(html).toContain('data-slot-name="lote-conflict"')
    expect(html).toContain("Del agente")
    expect(html).toContain(">Lo mío</textarea>")
    expect(html).toContain("Usar la actual")
    expect(html).toContain("Conservar lo mío")
    expect(html).not.toContain("Guardar cambios")
  })

  it("says that there are no lotes, or why they could not be read", () => {
    expect(renderPanel([])).toContain(LOTE_EMPTY_TEXT)
    const failed = renderPanel([], {}, OPEN, "Sin backend")
    expect(failed).toContain("Sin backend")
    expect(failed).not.toContain(LOTE_EMPTY_TEXT)
  })
})

describe("the result of scheduling a lote", () => {
  const report = (outcome: PieceReport["outcome"], pieceId: string = outcome): PieceReport => ({
    pieceId,
    outcome,
    message: `Motivo ${pieceId}`,
  })

  it("never calls a partial failure a success", () => {
    expect(reportTitle([report("scheduled"), report("already")])).toBe("Lote programado.")
    expect(reportTitle([report("scheduled"), report("rejected")])).toBe(
      "Se programó 1 pieza. 1 pieza quedó sin programar.",
    )
    expect(reportTitle([report("rejected"), report("already")])).toBe(
      "No se programó ninguna pieza. 1 pieza quedó sin programar.",
    )
  })

  it("names each piece with its reason", () => {
    const html = renderToStaticMarkup(
      createElement(LoteReport, {
        pieces: [piece({ id: "a" }), piece({ id: "b", network: "tiktok", format: "video" })],
        reports: [report("scheduled", "a"), report("rejected", "b")],
        onDismiss: noop,
      }),
    )
    expect(html).toContain("Pieza 1 (Instagram · Publicación)")
    expect(html).toContain("Pieza 2 (TikTok · Vídeo)")
    expect(html).toContain("Motivo b")
    expect(html).toContain("text-danger")
  })
})

describe("asking the agent for a fix", () => {
  it("carries the piece, its revision and the tool, through the queue of the conversation", async () => {
    const text = fixPrompt(
      piece({ revision: 4 }),
      "Pieza 1 (Instagram · Publicación)",
      " Más corto ",
    )
    expect(text).toContain("Más corto")
    expect(text).toContain("edit_piece")
    expect(text).toContain("pieceId: p1, revision: 4")
    const prompt = vi.fn(async () => ({ ok: true }))
    const control = createSessionControl(
      { prompt, interrupt: vi.fn(), forceStop: vi.fn(), queue: vi.fn(), respond: vi.fn() },
      () => ({
        providerId: "claude",
        model: "claude-opus-5-6",
        options: [],
        runtimeMode: "full-access",
        interactionMode: "default",
      }),
      "main",
    )
    await expect(control.prompt(text, "queue")).resolves.toEqual({ ok: true })
    expect(prompt).toHaveBeenCalledWith(
      text,
      undefined,
      expect.objectContaining({ dispatch: "queue", threadId: "main" }),
    )
  })
})

describe("asking for the picture", () => {
  it("says that an approved text must not change", () => {
    expect(visualPrompt(piece(), "Pieza 1")).toContain("edit_piece")
    const text = visualPrompt(piece({ approvedParts: ["text"], revision: 2 }), "Pieza 1")
    expect(text).toContain("El texto ya está aprobado")
    expect(text).toContain("p1, revision: 2")
    expect(text).not.toContain("edit_piece")
  })
})

describe("the version on screen", () => {
  const file = (id: string, type: "image" | "video") =>
    ({
      id,
      type,
      mime: type === "video" ? "video/mp4" : "image/png",
      width: 1080,
      height: 1920,
      ...(type === "video" ? { durationMs: 6000 } : {}),
    }) as const

  it("goes to the agent with the tool that changes it", () => {
    const ask = (media: ReturnType<typeof file>[]) => fixPrompt(piece({ media }), "Pieza 1", "Azul")
    expect(ask([])).not.toContain("read_design")
    expect(ask([file("v1", "video")])).toMatch(/vídeo v1\..*read_design.*create_video/)
    expect(ask([file("i1", "image")])).toMatch(/imagen i1\..*read_design.*create_design/)
    expect(ask([file("i1", "image"), file("i2", "image")])).toContain("1: i1, 2: i2")
  })
})

describe("the date of a piece", () => {
  it("says what is missing", () => {
    expect(scheduleLabel("", "")).toBe("Sin fecha")
    expect(scheduleLabel("2026-12-17", "")).toContain("falta la hora")
    expect(scheduleLabel("", "10:00")).toContain("Falta el día")
  })

  it("offers seven real days, the hours and the time zone of the piece", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"))
    const html = renderToStaticMarkup(
      createElement(LoteSchedule, {
        id: "p1",
        date: "2027-01-01",
        time: "07:45",
        timeZone: "America/Lima",
        initialOpen: true,
        onChange: noop,
      }),
    )
    vi.useRealTimers()
    expect(html).toContain('aria-label="Mié 30 dic 2026"')
    expect(html).toContain('aria-label="Mar 5 ene 2027"')
    expect(html).toContain('value="07:45"')
    expect(html).toContain("Zona horaria: America/Lima")
    expect(html).not.toContain("Mejor hora")
  })
})
