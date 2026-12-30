import type { Client, LotesBridge, Routine, Task } from "@aivora/contracts"
import { createElement, isValidElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ChatHeaderView, type ClientCardToggle } from "../src/chat/chat-header"
import { ChatArea } from "../src/chat/client-card/chat-area"
import { ClientCardContent } from "../src/chat/client-card/client-card"
import {
  CLIENT_CARD_GAP,
  CLIENT_CARD_WIDTH,
  type ClientCardDensity,
  clientCardDensity,
  clientCardPlacement,
} from "../src/chat/client-card/client-card-layout"
import {
  type ClientCardSources,
  clientCardData,
  clientPieces,
} from "../src/chat/client-card/client-card-model"
import { pendingLessons } from "../src/chat/client-card/use-client-extras"
import { type LiveChat, LiveChatContext } from "../src/chat/live-chat"
import { NewChatProvider } from "../src/chat/new-chat-context"
import { ClientsProvider } from "../src/clients/clients-context"
import { BrowserProvider } from "../src/layout/browser-context"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { createLotesStore } from "../src/lotes/lotes-store"
import { approvePiece } from "../src/lotes/piece-actions"
import { nextSlot } from "../src/routines/routines-model"
import { createPreferencesStore } from "../src/settings/preferences"
import { SettingsDialog } from "../src/settings/settings-dialog"
import { CLIENTS } from "./clients-fixture"
import { at, piece } from "./lotes-fixture"

const TODAY = "2026-12-22"
const NOW = new Date(2026, 11, 22, 12, 0).getTime()
const CLIENT: Client = {
  id: "ca",
  name: "Café Andino",
  initials: "CA",
  color: "#60A5FA",
  brandNotes: "Tono cercano, sin tecnicismos.",
  instagramAccount: "@cafeandino",
  facebookAccount: "Café Andino Perú",
}
const ROUTINE: Routine = {
  id: "r1",
  clientId: "ca",
  prompt: "Prepara ideas",
  days: [3],
  time: "09:00",
  selection: { provider: "claude", model: "some-model", options: [] },
  runtimeMode: "approval-required",
  enabled: true,
  handledUntil: 0,
}

function task(id: string, dueDate?: string, clientId = "ca"): Task {
  return {
    id,
    title: `Tarea ${id}`,
    notes: "",
    clientId,
    revision: 1,
    history: [{ kind: "created", by: "person", at: "2026-12-01T10:00:00.000Z" }],
    ...(dueDate === undefined ? {} : { dueDate }),
  }
}

const SOURCES: ClientCardSources = {
  client: CLIENT,
  pieces: [
    piece({ id: "d1" }),
    piece({ id: "d2" }),
    piece({ id: "a1", status: "approved", schedule: undefined }),
    piece({ id: "s4", status: "scheduled", schedule: at("2026-12-29") }),
    piece({ id: "s1", status: "scheduled", schedule: at("2026-12-23"), network: "facebook" }),
    piece({ id: "s3", status: "scheduled", schedule: at("2026-12-28") }),
    piece({ id: "s2", status: "scheduled_in_meta", schedule: at("2026-12-24") }),
    piece({ id: "old", status: "scheduled_in_meta", schedule: at("2026-12-02") }),
    piece({ id: "f1", status: "failed" }),
    piece({ id: "f2", status: "doubtful" }),
    piece({ id: "x1", status: "failed", clientId: "gd" }),
  ],
  tasks: [
    task("next", "2026-12-30"),
    task("free"),
    task("today", TODAY),
    task("late", "2026-12-20"),
    task("foreign", "2026-12-01", "gd"),
  ],
  routines: [ROUTINE, { ...ROUTINE, id: "r2", prompt: "Ajena", clientId: "gd", days: [2, 3] }],
  proposals: 2,
  lessons: 1,
  now: NOW,
}

function render(sources: ClientCardSources, density: ClientCardDensity = "full"): string {
  return renderToStaticMarkup(
    createElement(
      SettingsDialog,
      null,
      createElement(ClientCardContent, {
        data: clientCardData(sources),
        density,
        today: TODAY,
        onOpenClient: () => undefined,
        onOpenPiece: () => undefined,
        onOpenTask: () => undefined,
      }),
    ),
  )
}

const EMPTY = { pieces: [], tasks: [], routines: [], proposals: 0, lessons: 0, now: NOW }

describe("the content of the client card", () => {
  it("shows every section in order", () => {
    const html = render(SOURCES)
    const order = [
      "Café Andino",
      "@cafeandino",
      "Café Andino Perú",
      "Publicaciones",
      "2 por revisar",
      "1 aprobada sin fecha",
      "Fallida",
      "Por comprobar",
      "Tareas",
      "Tarea late",
      "Tarea today",
      "Tarea next",
      "1 tarea más",
      "Rutinas",
      "Prepara ideas",
      "09:00",
      "Marca",
      "Tono cercano",
      "2 propuestas por aprobar",
      "1 lección por aprobar",
    ].map((text) => html.indexOf(text))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it("keeps the next three scheduled pieces, without the past ones", () => {
    const { next, failed } = clientPieces(SOURCES.pieces, NOW)
    expect(next.map(({ id }) => id)).toEqual(["s1", "s2", "s3"])
    expect(failed.map(({ id }) => id)).toEqual(["f1", "f2", "x1"])
  })

  it("shows only the name and the accounts of a client without content", () => {
    const html = render({ ...EMPTY, client: { ...CLIENT, brandNotes: " " } })
    expect(html).toContain("Café Andino")
    expect(html).toContain("@cafeandino")
    expect(html.match(/<section/g)).toHaveLength(1)
    expect(html).not.toMatch(/>0 /)
  })

  it("never shows the data of another client", () => {
    const html = render(SOURCES)
    expect(html).not.toContain("Tarea foreign")
    expect(html).not.toContain("Ajena")
    const other = render({ ...SOURCES, client: CLIENTS[2] as Client, proposals: 0, lessons: 0 })
    expect(other).toContain("Monte Pardo")
    expect(other.match(/<section/g)).toHaveLength(1)
  })

  it("changes when a piece is approved in the chat", async () => {
    const draft = piece({ network: "facebook", schedule: undefined })
    const lote = { id: "l1", clientId: "ca" }
    const bridge: LotesBridge = {
      listLotes: async () => ({ ok: true, lotes: [lote], pieces: [draft] }),
      changeLote: async () => ({
        ok: true,
        lotes: [lote],
        pieces: [{ ...draft, revision: 2, status: "approved" }],
      }),
    }
    const store = createLotesStore(bridge)
    await store.load()
    const card = () => render({ ...EMPTY, client: CLIENT, pieces: store.getSnapshot().pieces })
    expect(card()).toContain("1 por revisar")
    await approvePiece(store.change, draft)
    expect(card()).toContain("1 aprobada sin fecha")
    expect(card()).not.toContain("por revisar")
  })

  it("folds to fewer rows and keeps the counts", () => {
    const compact = render(SOURCES, "compact")
    expect(compact).not.toContain("<h3")
    expect(compact).toContain("Tarea late")
    expect(compact).toContain("3 tareas más")
    const essential = render(SOURCES, "essential")
    expect(essential).not.toContain("Tarea late")
    expect(essential).toContain("4 tareas abiertas")
    expect(essential).toContain("2 por revisar")
    expect(essential).toContain("Fallida")
  })

  it("counts only the lessons that wait", () => {
    const counts = { pending: 230, approved: 2, memories: 5 }
    expect(pendingLessons({ ok: true, entries: [], total: 237, counts })).toBe(230)
    expect(pendingLessons({ ok: false, message: "La memoria no está instalada." })).toBe(0)
  })
})

describe("the shortcuts of the client card", () => {
  type Handlers = { onClick?: () => void; onOpen?: () => void; children?: ReactNode }

  function handlers(node: ReactNode): (() => void)[] {
    if (Array.isArray(node)) return node.flatMap(handlers)
    if (!isValidElement<Handlers>(node)) return []
    const { onClick, onOpen, children } = node.props
    const own = onClick ?? onOpen
    return [...(own === undefined ? [] : [own]), ...handlers(children)]
  }

  it("open the section of the client that each one is about", () => {
    const opened: string[] = []
    const content = ClientCardContent({
      data: clientCardData({ ...SOURCES, pieces: [], tasks: [], routines: [] }),
      density: "full",
      today: TODAY,
      onOpenClient: (section) => opened.push(section),
      onOpenPiece: () => undefined,
      onOpenTask: () => undefined,
    })
    for (const open of handlers(content)) open()
    expect(opened).toEqual(["general", "brand", "brand", "memory"])
  })
})

describe("the next time of a routine", () => {
  it("is later today, another day or the same day of the next week", () => {
    const next = (days: readonly number[], time: string) => nextSlot({ days, time }, NOW)
    expect(next([2], "12:30")).toBe(new Date(2026, 11, 22, 12, 30).getTime())
    expect(next([2, 5], "09:00")).toBe(new Date(2026, 11, 25, 9, 0).getTime())
    expect(next([2], "09:00")).toBe(new Date(2026, 11, 29, 9, 0).getTime())
  })

  it("ignores a paused routine", () => {
    const routines = [{ ...ROUTINE, enabled: false }]
    expect(clientCardData({ ...SOURCES, routines }).routine).toBeUndefined()
  })
})

describe("the room for the client card", () => {
  const space = { width: 1200, height: 700, chatWidth: 800 }

  it("hides when the chat would be too narrow or too low", () => {
    expect(clientCardPlacement({ ...space, width: 987 })).toBeNull()
    expect(clientCardPlacement({ ...space, width: 988 })).not.toBeNull()
    expect(clientCardPlacement({ ...space, height: 183 })).toBeNull()
  })

  it("keeps the chat clear of the card at every width", () => {
    for (const chatWidth of [680, 800, 1000]) {
      for (let width = 988; width < 2400; width += 7) {
        const inset = clientCardPlacement({ ...space, width, chatWidth })?.chatInsetEnd ?? 0
        const box = Math.min(width, chatWidth + inset)
        const right = (width + box) / 2 - inset - 24
        expect(right).toBeLessThanOrEqual(width - CLIENT_CARD_WIDTH - CLIENT_CARD_GAP - 32)
        expect(box - inset - 48).toBeGreaterThanOrEqual(Math.min(640, chatWidth - 48))
      }
    }
    expect(clientCardPlacement({ ...space, width: 2400 })?.chatInsetEnd).toBe(0)
  })

  it("folds by the height that the content needs", () => {
    expect(clientCardDensity(400, { full: 0, compact: 0 })).toBe("full")
    expect(clientCardDensity(400, { full: 500, compact: 0 })).toBe("compact")
    expect(clientCardDensity(400, { full: 500, compact: 450 })).toBe("essential")
    expect(clientCardDensity(600, { full: 500, compact: 450 })).toBe("full")
  })
})

function toggleTag(html: string): string | undefined {
  return html.match(/<button[^>]*aria-label="Datos del cliente"[^>]*>/)?.[0]
}

describe("the button of the client card", () => {
  afterEach(() => vi.unstubAllGlobals())

  function header(clientCard: ClientCardToggle): string | undefined {
    return toggleTag(
      renderToStaticMarkup(
        createElement(ChatHeaderView, {
          title: null,
          client: null,
          browserOpen: false,
          panelOpen: false,
          clientCard,
          onNewConversation: () => undefined,
          onToggleBrowser: null,
          onTogglePanel: () => undefined,
        }),
      ),
    )
  }

  function area(clientId?: string): string {
    const chat = { threads: [] } as unknown as LiveChat
    return renderToStaticMarkup(
      createElement(
        ViewProvider,
        null,
        createElement(
          ClientsProvider,
          { initialState: { status: "ready", clients: CLIENTS } },
          createElement(
            BrowserProvider,
            { clientId },
            createElement(
              ConversationProvider,
              { initialConversationId: null },
              createElement(
                LiveChatContext.Provider,
                { value: chat },
                createElement(
                  NewChatProvider,
                  null,
                  createElement(ChatArea, {
                    onOpenPiece: () => undefined,
                    onOpenTask: () => undefined,
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
    )
  }

  it("says if the card is visible and if there is room", () => {
    const onToggle = () => undefined
    expect(header({ open: true, fits: true, onToggle })).toContain('aria-pressed="true"')
    expect(header({ open: false, fits: true, onToggle })).toContain('aria-pressed="false"')
    const narrow = header({ open: true, fits: false, onToggle })
    expect(narrow).toContain('aria-pressed="false"')
    expect(narrow).toContain('aria-disabled="true"')
  })

  it("exists only in a chat with a client", () => {
    expect(toggleTag(area("ca"))).toBeDefined()
    expect(toggleTag(area())).toBeUndefined()
  })

  it("does not exist on a phone", () => {
    vi.stubGlobal("aivora", { mediaUrl: async () => "" })
    vi.stubGlobal("matchMedia", () => ({ matches: true }))
    expect(toggleTag(area("ca"))).toBeUndefined()
  })

  it("remembers the choice", () => {
    const saved = new Map<string, string>()
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    } as unknown as Storage
    expect(createPreferencesStore(storage).get().clientCard).toBe(true)
    createPreferencesStore(storage).set({ clientCard: false })
    expect(createPreferencesStore(storage).get().clientCard).toBe(false)
  })
})
