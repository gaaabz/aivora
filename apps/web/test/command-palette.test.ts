import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { Command } from "../src/components/ui/command"
import { PaletteBody } from "../src/palette/command-palette"
import {
  filterPalette,
  handlePaletteShortcut,
  type PaletteItem,
  selectPaletteItem,
} from "../src/palette/palette-model"
import { CLIENTS } from "./clients-fixture"

const SOURCES = {
  clients: CLIENTS,
  threads: [
    { id: "main", title: "Copys para campaña de Navidad" },
    { id: "new-1", title: "Calendario de diciembre" },
  ],
}

function labels(query: string): string[] {
  return filterPalette(query, SOURCES).flatMap((group) => group.items.map((item) => item.label))
}

describe("filterPalette", () => {
  it("returns the sections, the clients and the conversations in that order when the query is empty", () => {
    const groups = filterPalette("", SOURCES)
    expect(groups.map((group) => group.label)).toEqual([
      "Acciones",
      "Ir a",
      "Clientes",
      "Conversaciones",
    ])
    expect(groups[1]?.items.map((item) => item.label)).toEqual([
      "Chat",
      "Contenido",
      "Gráficas",
      "Tareas",
    ])
    expect(groups[2]?.items).toHaveLength(3)
    expect(groups[3]?.items).toHaveLength(2)
  })

  it("carries the avatar of each client and the title of each conversation", () => {
    const groups = filterPalette("", SOURCES)
    expect(groups[1]?.items.every((item) => item.hint === "Sección")).toBe(true)
    expect(groups[2]?.items[0]).toMatchObject({
      kind: "client",
      id: "gd",
      label: "Gota Dulce",
      initials: "GD",
      color: "#4ADE80",
    })
    expect(groups[3]?.items[0]).toMatchObject({ kind: "conversation", id: "main" })
  })

  it("keeps only the sections when there are no clients nor conversations", () => {
    expect(filterPalette("").map((group) => group.label)).toEqual(["Acciones", "Ir a"])
  })

  it("matches conversation titles case-insensitively and ignores surrounding spaces", () => {
    expect(labels("  NAVIDAD ")).toEqual(["Copys para campaña de Navidad"])
  })

  it("matches clients by name", () => {
    expect(labels("monte")).toEqual(["Monte Pardo"])
  })

  it("matches sections by name and keeps their group only", () => {
    const groups = filterPalette("gráf")
    expect(groups.map((group) => group.label)).toEqual(["Ir a"])
    expect(labels("gráf")).toEqual(["Gráficas"])
  })

  it("returns no groups when nothing matches", () => {
    expect(filterPalette("zzzz")).toEqual([])
  })
})

describe("selectPaletteItem", () => {
  const conversation = filterPalette("calendario de diciembre", SOURCES)[0]?.items[0] as PaletteItem
  const section = filterPalette("tareas")[0]?.items[0] as PaletteItem

  it("opens a conversation: sets it active and switches to chat", () => {
    const setView = vi.fn()
    const setActiveConversationId = vi.fn()
    selectPaletteItem(conversation, {
      setView,
      setActiveConversationId,
      pickClient: vi.fn(),
      startChat: vi.fn(),
    })
    expect(setActiveConversationId).toHaveBeenCalledExactlyOnceWith("new-1")
    expect(setView).toHaveBeenCalledExactlyOnceWith("chat")
  })

  it("picks a client and switches to chat", () => {
    const setView = vi.fn()
    const setActiveConversationId = vi.fn()
    const pickClient = vi.fn()
    const client = filterPalette("monte", SOURCES)[0]?.items[0] as PaletteItem
    selectPaletteItem(client, { setView, setActiveConversationId, pickClient, startChat: vi.fn() })
    expect(pickClient).toHaveBeenCalledExactlyOnceWith("mp")
    expect(setView).toHaveBeenCalledExactlyOnceWith("chat")
    expect(setActiveConversationId).not.toHaveBeenCalled()
  })

  it("starts a new chat and leaves the rest to it", () => {
    const setView = vi.fn()
    const startChat = vi.fn()
    const action = filterPalette("nuevo chat")[0]?.items[0] as PaletteItem
    selectPaletteItem(action, {
      setView,
      setActiveConversationId: vi.fn(),
      pickClient: vi.fn(),
      startChat,
    })
    expect(startChat).toHaveBeenCalledOnce()
    expect(setView).not.toHaveBeenCalled()
  })

  it("says the client of a conversation and finds it by that name", () => {
    const threads = [{ id: "t1", title: "Ideas de enero", clientId: "mp" }]
    const groups = filterPalette("monte", { clients: CLIENTS, threads })
    expect(groups.at(-1)?.items[0]).toMatchObject({ id: "t1", hint: "Monte Pardo" })
  })

  it("opens a section: switches the view and leaves the conversation alone", () => {
    const setView = vi.fn()
    const setActiveConversationId = vi.fn()
    selectPaletteItem(section, {
      setView,
      setActiveConversationId,
      pickClient: vi.fn(),
      startChat: vi.fn(),
    })
    expect(setView).toHaveBeenCalledExactlyOnceWith("tareas")
    expect(setActiveConversationId).not.toHaveBeenCalled()
  })
})

describe("handlePaletteShortcut", () => {
  function press(key: string, modifiers: { metaKey?: boolean; ctrlKey?: boolean }) {
    const toggle = vi.fn()
    const preventDefault = vi.fn()
    handlePaletteShortcut(
      {
        key,
        metaKey: modifiers.metaKey ?? false,
        ctrlKey: modifiers.ctrlKey ?? false,
        preventDefault,
      },
      toggle,
    )
    return { toggle, preventDefault }
  }

  it("toggles on Ctrl+K and prevents the default", () => {
    const { toggle, preventDefault } = press("k", { ctrlKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(1)
  })

  it("toggles on Meta+K, including an uppercase K", () => {
    const { toggle, preventDefault } = press("K", { metaKey: true })
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(1)
  })

  it("ignores K without a modifier", () => {
    const { toggle, preventDefault } = press("k", {})
    expect(toggle).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
  })

  it("ignores other keys with a modifier", () => {
    const { toggle, preventDefault } = press("j", { ctrlKey: true })
    expect(toggle).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
  })
})

function renderBody(query: string): string {
  return renderToStaticMarkup(
    createElement(
      Command,
      { shouldFilter: false },
      createElement(PaletteBody, { sources: SOURCES, initialQuery: query, onSelect: () => {} }),
    ),
  )
}

describe("PaletteBody", () => {
  it("renders the placeholder, the Esc hint, the group headings and the footer", () => {
    const html = renderBody("")
    expect(html).toContain('placeholder="Busca un cliente, una conversación o una sección…"')
    expect(html).toContain(">Esc</kbd>")
    expect(html).toContain("Ir a")
    expect(html).toContain("Conversaciones")
    expect(html).toContain("↑↓ navegar")
    expect(html).toContain("↵ abrir")
    expect(html).toContain("Esc cerrar")
    expect(html).not.toContain("Sin resultados.")
  })

  it("renders clients with their initials and the hint text", () => {
    const html = renderBody("café")
    expect(html).toContain(">CA<")
    expect(html).toContain(">Cliente<")
    expect(html).toContain("Café Andino (prueba QA)")
    expect(html).not.toContain("Monte Pardo")
  })

  it("draws the client initials as a rounded rectangle, not a circle", () => {
    const html = renderBody("café")
    const tag = html.slice(html.lastIndexOf("<", html.indexOf(">CA<")), html.indexOf(">CA<") + 1)
    expect(tag).not.toContain("rounded-full")
    expect(tag).toMatch(/rounded-(sm|md|lg|\[)/)
  })

  it("renders Sin resultados. when nothing matches", () => {
    const html = renderBody("zzzz")
    expect(html).toContain("Sin resultados.")
    expect(html).not.toContain("Conversaciones")
  })
})
