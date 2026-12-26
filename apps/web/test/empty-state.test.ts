import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { EmptyState, EmptyStateView } from "../src/chat/empty-state"
import {
  knownFilter,
  NewChatProvider,
  readClientFilter,
  SUGGESTIONS,
  saveClientFilter,
  startChat,
  suggestionHandler,
  withoutTask,
} from "../src/chat/new-chat-context"
import { ALL_CLIENTS, matchClient, NO_CLIENT } from "../src/clients/client-choice"
import { ClientPickerBody } from "../src/clients/client-picker"
import { ClientsProvider } from "../src/clients/clients-context"
import { FIRST_CLIENT_LABEL } from "../src/clients/clients-notice"
import type { ClientsState } from "../src/clients/clients-store"
import { AppLayout } from "../src/layout/app-layout"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { CLIENTS } from "./clients-fixture"

const [first, second] = CLIENTS
if (first === undefined || second === undefined) throw new Error("fixture needs two clients")

function renderView(clientId: string): string {
  const client = CLIENTS.find((candidate) => candidate.id === clientId) ?? null
  return renderToStaticMarkup(
    createElement(EmptyStateView, {
      client,
      clients: CLIENTS,
      suggestions: SUGGESTIONS,
      onPickClient: () => undefined,
      onCreateClient: () => undefined,
      onSuggestion: () => undefined,
    }),
  )
}

function renderLayout(conversationId: string | null): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      { initialView: "chat" },
      createElement(AppLayout, { initialConversationId: conversationId }),
    ),
  )
}

function renderContainer(
  conversationId: string | null,
  initialState: ClientsState = { status: "ready", clients: CLIENTS },
): string {
  return renderToStaticMarkup(
    createElement(
      ClientsProvider,
      { initialState },
      createElement(
        ConversationProvider,
        { initialConversationId: conversationId },
        createElement(NewChatProvider, null, createElement(EmptyState)),
      ),
    ),
  )
}

describe("SUGGESTIONS", () => {
  it("are the four design suggestions, verbatim", () => {
    expect(SUGGESTIONS).toEqual([
      "Plan de contenido de la semana",
      "3 posts para Instagram",
      "Resumen del cliente",
      "Ideas para reels",
    ])
  })
})

describe("EmptyStateView", () => {
  it("renders the headline with the selected client and its color", () => {
    const html = renderView(first.id)
    expect(html).toContain('data-slot-name="empty-state"')
    expect(html).toContain("¿Qué creamos para")
    expect(html).toContain(first.name)
    expect(html).toContain(`color:${first.color}`)
    expect(html).toContain(">?<")
  })

  it("updates the headline when the client changes", () => {
    const html = renderView(second.id)
    expect(html).toContain(second.name)
    expect(html).toContain(`color:${second.color}`)
    expect(html).not.toContain(`>${first.name}`)
  })

  it("renders one clickable suggestion per design suggestion", () => {
    const html = renderView(first.id)
    for (const text of SUGGESTIONS) {
      expect(html).toMatch(new RegExp(`<button[^>]*>${text}</button>`))
    }
  })

  it("renders the client picker trigger as a button with a Lucide chevron and no emoji", () => {
    const html = renderView(first.id)
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>/)
    expect(html).toContain("lucide-chevron-down")
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})

describe("ClientPickerBody", () => {
  function renderPicker(selectedId: string, withAll = false): string {
    return renderToStaticMarkup(
      createElement(ClientPickerBody, {
        clients: CLIENTS,
        selectedId,
        title: "Cliente del chat",
        withAll,
        onPick: () => undefined,
        onCreate: () => undefined,
      }),
    )
  }

  it("offers the search, every client, no client and a new client", () => {
    const html = renderPicker(first.id)
    expect(html).toContain('placeholder="Buscar cliente…"')
    for (const client of CLIENTS) {
      expect(html).toContain(client.name)
      expect(html).toContain(client.initials)
    }
    expect(html).toContain("Sin cliente")
    expect(html).toContain("Crear cliente")
    expect(html).not.toContain("Todos los clientes")
    expect(renderPicker(ALL_CLIENTS, true)).toContain("Todos los clientes")
  })

  it("marks only the selected option with a check", () => {
    for (const id of [second.id, NO_CLIENT]) {
      expect(renderPicker(id).match(/lucide-check/g)).toHaveLength(1)
    }
  })

  it("finds a client without its accents or capitals", () => {
    expect(matchClient("ca", "cafe andino", ["Café Andino"])).toBe(1)
    expect(matchClient("ca", "CAFÉ", ["Café Andino"])).toBe(1)
    expect(matchClient("ca", "ca-1", ["Café Andino"])).toBe(0)
  })
})

describe("suggestionHandler", () => {
  it("stores the chosen text as the draft", () => {
    const setDraft = vi.fn()
    suggestionHandler(setDraft)("Ideas para reels")
    expect(setDraft).toHaveBeenCalledExactlyOnceWith("Ideas para reels")
  })
})

describe("startChat", () => {
  function run(filter: string, linked = false) {
    const actions = { pickClient: vi.fn(), setActiveConversationId: vi.fn(), setView: vi.fn() }
    startChat({ filter, linked, ...actions })
    expect(actions.setActiveConversationId).toHaveBeenCalledExactlyOnceWith(null)
    expect(actions.setView).toHaveBeenCalledExactlyOnceWith("chat")
    return actions.pickClient
  }

  it("opens the home and starts with the client of the active filter", () => {
    expect(run(second.id)).toHaveBeenCalledExactlyOnceWith(second.id)
    expect(run(NO_CLIENT)).toHaveBeenCalledExactlyOnceWith(NO_CLIENT)
  })

  it("keeps the chosen client without a filter or when the draft belongs to a task", () => {
    expect(run(ALL_CLIENTS)).not.toHaveBeenCalled()
    expect(run(second.id, true)).not.toHaveBeenCalled()
  })
})

describe("the draft of a new chat", () => {
  it("keeps its text when the client changes and only drops the task", () => {
    const task = { id: "t", title: "Tarea", clientId: first.id }
    const other = { text: "otro", task }
    expect(withoutTask({ new: { text: "hola", task }, main: other })).toEqual({
      new: { text: "hola" },
      main: other,
    })
    const plain = { new: { text: "hola" } }
    expect(withoutTask(plain)).toBe(plain)
  })
})

describe("the client filter", () => {
  function memoryStorage(): Storage {
    const values = new Map<string, string>()
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    } as Storage
  }

  it("survives a restart and falls back to all the clients", () => {
    const storage = memoryStorage()
    expect(readClientFilter(storage)).toBe(ALL_CLIENTS)
    saveClientFilter(storage, second.id)
    expect(readClientFilter(storage)).toBe(second.id)
    expect(readClientFilter(undefined)).toBe(ALL_CLIENTS)
  })

  it("is dropped only once the client is known to be gone", () => {
    expect(knownFilter("borrado", { status: "loading", clients: [] })).toBe("borrado")
    expect(knownFilter("borrado", { status: "ready", clients: CLIENTS })).toBe(ALL_CLIENTS)
    expect(knownFilter(second.id, { status: "ready", clients: CLIENTS })).toBe(second.id)
    expect(knownFilter(NO_CLIENT, { status: "ready", clients: [] })).toBe(NO_CLIENT)
  })
})

describe("EmptyState container", () => {
  it("shows when there is no active conversation", () => {
    const html = renderContainer(null)
    expect(html).toContain('data-slot-name="empty-state"')
    expect(html).toContain("¿Qué creamos hoy?")
    expect(html).toContain('aria-label="Cliente: Sin cliente"')
    expect(html).not.toContain(FIRST_CLIENT_LABEL)
  })

  it("stays usable without clients and offers to create the first one", () => {
    const html = renderContainer(null, { status: "ready", clients: [] })
    expect(html).toContain("¿Qué creamos hoy?")
    expect(html).toContain('aria-label="Cliente: Sin cliente"')
    expect(html).toContain(FIRST_CLIENT_LABEL)
    for (const text of SUGGESTIONS) expect(html).toContain(text)
  })

  it("does not claim there are no clients while they load or when they fail", () => {
    expect(renderContainer(null, { status: "loading", clients: [] })).not.toContain(
      FIRST_CLIENT_LABEL,
    )
    const failed = renderContainer(null, { status: "error", clients: [], error: "sin acceso" })
    expect(failed).not.toContain(FIRST_CLIENT_LABEL)
    expect(failed).toContain("sin acceso")
    expect(failed).toContain("Reintentar")
  })

  it("renders nothing when a conversation is active", () => {
    expect(renderContainer("t1")).not.toContain('data-slot-name="empty-state"')
  })
})

describe("empty state in the layout", () => {
  it("sits inside the chat column when no conversation is active", () => {
    const html = renderLayout(null)
    const column = html.slice(html.indexOf('data-slot-name="chat-column"'))
    expect(column).toContain('data-slot-name="empty-state"')
    expect(column).toContain("¿Qué creamos hoy?")
  })

  it("is hidden when a conversation is active", () => {
    expect(renderLayout("t1")).not.toContain('data-slot-name="empty-state"')
  })
})
