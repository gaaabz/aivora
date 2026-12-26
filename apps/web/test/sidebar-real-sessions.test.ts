import type { SessionThreadSummary } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { LiveChatContext, liveWiring } from "../src/chat/live-chat"
import {
  LISTENING,
  type LiveListening,
  listenToSession,
  readSessionBridge,
  type SessionFrame,
  sourceOf,
} from "../src/chat/live-session"
import { NewChatProvider } from "../src/chat/new-chat-context"
import { EMPTY_PROVIDER_STATE } from "../src/chat/provider-state"
import { readControlBridge } from "../src/chat/session-control"
import { LiveSessionList } from "../src/chat/sidebar-sessions"
import {
  conversationGroupsOf,
  providerStackOf,
  relativeSessionTime,
  type SidebarLayout,
  sidebarStatusOf,
} from "../src/chat/sidebar-sessions-model"
import { ALL_CLIENTS, MISSING_CLIENT, NO_CLIENT } from "../src/clients/client-choice"
import { ClientsProvider } from "../src/clients/clients-context"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { FoldedGroupsProvider } from "../src/sidebar/folded-groups"
import { ProviderStack } from "../src/sidebar/provider-stack"
import { CLIENTS, CONVERSATIONS } from "./clients-fixture"

const AT = "2026-01-01T10:00:00.000Z"
const LATER = "2026-01-01T10:00:20.000Z"
const NOW = Date.parse("2026-01-01T12:00:00.000Z")

const THREADS: readonly SessionThreadSummary[] = [
  {
    id: "new-2",
    title: "Segunda sesión real",
    status: "completed",
    providerId: "claude",
    instanceId: "claude-main",
    updatedAt: LATER,
  },
  {
    id: "main",
    title: "Arregla el botón de pago",
    status: "running",
    providerId: "codex",
    instanceId: "codex-main",
    updatedAt: AT,
  },
]

function createBridgeDouble(threads: readonly SessionThreadSummary[] | null) {
  let push: ((frame: SessionFrame) => void) | undefined
  const session = {
    follow: vi.fn(async (onFrame: (frame: SessionFrame) => void) => {
      push = onFrame
      if (threads === null) {
        return {
          ok: false as const,
          refusal: { code: "no_session_running" as const, message: "no session is running" },
        }
      }
      return { ok: true as const }
    }),
    stop: vi.fn(async () => undefined),
    prompt: vi.fn(async () => ({ ok: true })),
    interrupt: vi.fn(async () => ({ ok: true })),
    forceStop: vi.fn(async () => ({ ok: true })),
    queue: vi.fn(async () => ({ ok: true })),
    respond: vi.fn(async () => ({ ok: true })),
  }
  const aivora = { session }
  let listening: LiveListening = LISTENING
  listenToSession(readSessionBridge(aivora), (update) => {
    listening = update(listening)
  })
  const deliverSnapshot = (): void => {
    if (threads === null) return
    push?.({ type: "threads", threads })
    push?.({ type: "provider-snapshot", state: EMPTY_PROVIDER_STATE })
  }
  const chat = () => {
    const wiring = liveWiring(readControlBridge(aivora), () => undefined)
    return {
      source: sourceOf(listening),
      asking: listening.asking,
      provider: listening.provider,
      threads: listening.threads,
      respond: wiring.respond,
    }
  }
  return { deliverSnapshot, chat }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function renderSidebar(chat: ReturnType<typeof createBridgeDouble>["chat"]): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      null,
      createElement(
        ClientsProvider,
        { initialState: { status: "ready", clients: CLIENTS } },
        createElement(
          ConversationProvider,
          { initialConversationId: null },
          createElement(
            NewChatProvider,
            null,
            createElement(
              LiveChatContext.Provider,
              { value: chat() },
              createElement(FoldedGroupsProvider, null, createElement(LiveSessionList)),
            ),
          ),
        ),
      ),
    ),
  )
}

const FIXTURE_TITLES = CONVERSATIONS.map((conversation) => conversation.title)

describe("sidebar real sessions", () => {
  it("renders the sessions the backend bridge returns and none of the fixture ones", async () => {
    const double = createBridgeDouble(THREADS)
    await settle()
    double.deliverSnapshot()
    const html = renderSidebar(double.chat)
    expect(double.chat().source.kind).toBe("live")
    expect(html).toContain("Arregla el botón de pago")
    expect(html).toContain("Segunda sesión real")
    expect(html).toContain("Sin cliente")
    expect(html).not.toContain("claude-main")
    expect(html).toContain("Trabajando")
    expect(html).toContain("1 trabajando")
    for (const title of FIXTURE_TITLES) {
      expect(html).not.toContain(title)
    }
    for (const client of CLIENTS) {
      expect(html).not.toContain(client.name)
    }
    expect(html).not.toContain('data-slot-name="sidebar-empty"')
  })

  it("says it is loading until the backend answers", () => {
    const html = renderSidebar(createBridgeDouble(null).chat)
    expect(html).toContain("Cargando chats…")
    expect(html).not.toContain("Sin sesiones en ejecución")
  })

  it("shows an honest empty state when the backend has no session running", async () => {
    const double = createBridgeDouble(null)
    await settle()
    const html = renderSidebar(double.chat)
    expect(html).toContain('data-slot-name="sidebar-empty"')
    expect(html).toContain("Sin sesiones en ejecución")
    for (const title of FIXTURE_TITLES) {
      expect(html).not.toContain(title)
    }
  })

  it("shows an honest empty state when the backend has no conversations", async () => {
    const double = createBridgeDouble([])
    await settle()
    double.deliverSnapshot()
    const html = renderSidebar(double.chat)
    expect(double.chat().source.kind).toBe("live")
    expect(html).toContain('data-slot-name="sidebar-empty"')
    expect(html).toContain("Aún no hay chats.")
    for (const title of FIXTURE_TITLES) {
      expect(html).not.toContain(title)
    }
  })
})

describe("conversationGroupsOf", () => {
  const thread = (
    id: string,
    updatedAt: string | null,
    clientId?: string,
  ): SessionThreadSummary => ({
    id,
    title: id,
    status: "completed",
    providerId: "claude",
    instanceId: "claude-main",
    updatedAt,
    ...(clientId === undefined ? {} : { clientId }),
  })
  const MIXED = [
    thread("undated", null, "gd"),
    thread("old", "2026-01-01T08:00:00.000Z", "gd"),
    thread("gone", "2026-01-01T09:00:00.000Z", "borrado"),
    thread("gone-too", "2026-01-01T07:00:00.000Z", "borrado-2"),
    thread("free", "2026-01-01T11:59:55.000Z"),
    thread("recent", "2026-01-01T11:59:50.000Z", "ca"),
  ]
  const ids = (filter: string): readonly (readonly [string, readonly string[]])[] =>
    conversationGroupsOf(MIXED, CLIENTS, filter, NOW).map(({ id, conversations }) => [
      id,
      conversations.map((conversation) => conversation.id),
    ])

  it("puts the most recent client and chat first, and the chats without client last", () => {
    expect(ids(ALL_CLIENTS)).toEqual([
      ["ca", ["recent"]],
      [MISSING_CLIENT, ["gone", "gone-too"]],
      ["gd", ["old", "undated"]],
      [NO_CLIENT, ["free"]],
    ])
  })

  it("names each group, also when there is no client or it is gone", () => {
    const names = conversationGroupsOf(MIXED, CLIENTS, ALL_CLIENTS, NOW).map(
      ({ client }) => client.name,
    )
    expect(names).toEqual([
      "Café Andino (prueba QA)",
      "Cliente no disponible",
      "Gota Dulce",
      "Sin cliente",
    ])
  })

  it("keeps the group of the filtered client and hides the others", () => {
    expect(ids("gd")).toEqual([["gd", ["old", "undated"]]])
    expect(ids(NO_CLIENT)).toEqual([[NO_CLIENT, ["free"]]])
    expect(ids("mp")).toEqual([])
  })
})

describe("the sidebar settings", () => {
  const thread = (
    id: string,
    status: SessionThreadSummary["status"],
    clientId: string,
    extra: Partial<SessionThreadSummary> = {},
  ): SessionThreadSummary => ({
    id,
    title: id,
    status,
    providerId: "claude",
    instanceId: "claude-main",
    updatedAt: AT,
    clientId,
    ...extra,
  })
  const threads = [
    thread("busy", "running", "gd"),
    thread("quiet", "completed", "gd"),
    thread("other", "completed", "ca"),
    thread("hidden", "completed", "ca", { archivedAt: AT }),
  ]
  const groups = (layout: SidebarLayout) =>
    conversationGroupsOf(threads, CLIENTS, ALL_CLIENTS, NOW, layout).map(
      ({ client, conversations }) => [client.name, conversations.map(({ id }) => id)],
    )

  it("puts the working chats first and orders the clients by name", () => {
    expect(groups({ groupByClient: true, clientOrder: "name", workingSection: true })).toEqual([
      ["Trabajando", ["busy"]],
      ["Café Andino (prueba QA)", ["other"]],
      ["Gota Dulce", ["quiet"]],
    ])
  })

  it("shows one list without clients and never an archived chat", () => {
    expect(groups({ groupByClient: false, clientOrder: "recent", workingSection: false })).toEqual([
      ["Conversaciones", ["busy", "quiet", "other"]],
    ])
  })
})

describe("the providers of a chat", () => {
  const stack = (providers: ReturnType<typeof providerStackOf>): string =>
    renderToStaticMarkup(createElement(ProviderStack, { providers }))

  it("puts the current provider last and never repeats it", () => {
    expect(providerStackOf({ providerId: "claude" })).toEqual(["claude"])
    expect(providerStackOf({ providerId: "claude", usedProviderIds: ["claude", "codex"] })).toEqual(
      ["codex", "claude"],
    )
    expect(providerStackOf({ providerId: "codex", usedProviderIds: ["claude", "codex"] })).toEqual([
      "claude",
      "codex",
    ])
  })

  it("leaves out a provider that has no logo", () => {
    expect(providerStackOf({ providerId: "acp", usedProviderIds: ["claude"] })).toEqual([])
    expect(providerStackOf({ providerId: "codex", usedProviderIds: ["acp"] })).toEqual(["codex"])
    expect(stack([])).toBe("")
  })

  it("names the group once and hides the single icons from the screen reader", () => {
    const html = stack(["codex", "claude"])
    expect(html).toContain('aria-label="Codex, Claude (actual)" title="Codex, Claude (actual)"')
    expect(html.indexOf('aria-hidden="true"')).toBeLessThan(html.indexOf('aria-label="codex"'))
    expect(stack(["codex"])).toContain('aria-label="Codex" title="Codex"')
  })

  it("draws the current icon at 14px and the earlier ones at 12px, in grey", () => {
    const html = stack(["codex", "claude"])
    expect(html).toMatch(/opacity-35 grayscale"><span[^>]*aria-label="codex"[^>]*width:12px/)
    expect(html).toMatch(/opacity-60"><span[^>]*aria-label="claude"[^>]*width:14px/)
  })
})

describe("sidebarStatusOf", () => {
  it("maps every backend run status", () => {
    expect(sidebarStatusOf("preparing")).toBe("working")
    expect(sidebarStatusOf("starting")).toBe("working")
    expect(sidebarStatusOf("running")).toBe("working")
    expect(sidebarStatusOf("waiting")).toBe("input")
    expect(sidebarStatusOf("queued")).toBe("waiting")
    expect(sidebarStatusOf("completed")).toBe("done")
    expect(sidebarStatusOf("interrupted")).toBe("done")
    expect(sidebarStatusOf("failed")).toBe("done")
    expect(sidebarStatusOf("cancelled")).toBe("done")
  })
})

describe("relativeSessionTime", () => {
  it("labels backend timestamps relative to now", () => {
    expect(relativeSessionTime("2026-01-01T11:59:30.000Z", NOW)).toBe("ahora")
    expect(relativeSessionTime("2026-01-01T11:45:00.000Z", NOW)).toBe("15m")
    expect(relativeSessionTime("2026-01-01T10:00:00.000Z", NOW)).toBe("2h")
    expect(relativeSessionTime("2025-12-30T12:00:00.000Z", NOW)).toBe("2d")
    expect(relativeSessionTime(null, NOW)).toBe("")
    expect(relativeSessionTime("not-a-date", NOW)).toBe("")
  })
})
