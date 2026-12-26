import type { BrowserBridge, BrowserViewStatus } from "@aivora/contracts"
import { createElement, isValidElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { createBrowserToggle } from "../src/chat/browser-toggle"
import { ChatHeader, ChatHeaderView } from "../src/chat/chat-header"
import { NewChatProvider } from "../src/chat/new-chat-context"
import { TooltipContent } from "../src/components/ui/tooltip"
import { AppLayout } from "../src/layout/app-layout"
import { BrowserProvider } from "../src/layout/browser-context"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { VIEWS, type View } from "../src/layout/views"

function renderHeader(conversationId: string | null): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      null,
      createElement(
        BrowserProvider,
        null,
        createElement(
          ConversationProvider,
          { initialConversationId: conversationId },
          createElement(NewChatProvider, null, createElement(ChatHeader)),
        ),
      ),
    ),
  )
}

function renderView(props: {
  readonly browserOpen?: boolean
  readonly panelOpen?: boolean
}): string {
  return renderToStaticMarkup(
    createElement(ChatHeaderView, {
      title: "Piezas de lanzamiento del curso",
      client: { name: "Gota Dulce", color: "#4ADE80" },
      browserOpen: props.browserOpen ?? false,
      panelOpen: props.panelOpen ?? false,
      onNewConversation: () => undefined,
      onToggleBrowser: () => undefined,
      onTogglePanel: () => undefined,
    }),
  )
}

function hintSides(node: ReactNode): unknown[] {
  if (Array.isArray(node)) return node.flatMap(hintSides)
  if (!isValidElement<{ readonly children?: ReactNode; readonly side?: string }>(node)) return []
  if (node.type === TooltipContent) return [node.props.side]
  if (typeof node.type === "function" && node.type.name === "Hint") {
    return hintSides((node.type as (props: object) => ReactNode)(node.props))
  }
  return hintSides(node.props.children)
}

const DISABLED = / disabled=""/

function buttonTag(html: string, label: string): string {
  const match = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))
  expect(match, `button ${label}`).not.toBeNull()
  return match?.[0] ?? ""
}

describe("ChatHeader", () => {
  it("shows the title and client chip it is given", () => {
    const html = renderView({})
    expect(html).toContain('data-slot-name="chat-header"')
    expect(html).toContain("Piezas de lanzamiento del curso")
    expect(html).toContain("Gota Dulce")
    expect(html).toContain("background:#4ADE80")
  })

  it("renders no title nor client chip without an active conversation", () => {
    const html = renderHeader(null)
    expect(html).toContain('data-slot-name="chat-header"')
    expect(html).not.toContain('data-slot-name="chat-title"')
    expect(html).not.toContain('data-slot-name="chat-client"')
    expect(html).toContain('aria-label="Nuevo chat"')
  })

  it("has an aria-label on each of the three actions", () => {
    const html = renderHeader("t1")
    for (const label of ["Nuevo chat", "Navegador", "Barra lateral"]) {
      expect(html).toMatch(new RegExp(`<button[^>]*aria-label="${label}"`))
    }
  })

  it("keeps every action enabled when there is no bridge, using the embedded view", () => {
    const html = renderHeader("t1")
    expect(buttonTag(html, "Navegador")).not.toMatch(DISABLED)
    expect(buttonTag(html, "Nuevo chat")).not.toMatch(DISABLED)
    expect(buttonTag(html, "Barra lateral")).not.toMatch(DISABLED)
  })
})

describe("ChatHeaderView hints", () => {
  it("open downwards, away from the native window buttons", () => {
    const header = ChatHeaderView({
      title: null,
      client: null,
      browserOpen: false,
      panelOpen: false,
      onNewConversation: () => undefined,
      onToggleBrowser: () => undefined,
      onTogglePanel: () => undefined,
    })
    expect(hintSides(header)).toEqual(["bottom", "bottom", "bottom"])
  })
})

describe("ChatHeaderView toggles", () => {
  it("reflects the browser state as pressed or not", () => {
    expect(buttonTag(renderView({ browserOpen: true }), "Navegador")).toContain(
      'aria-pressed="true"',
    )
    expect(buttonTag(renderView({ browserOpen: false }), "Navegador")).toContain(
      'aria-pressed="false"',
    )
  })

  it("reflects the sidebar state as pressed or not", () => {
    expect(buttonTag(renderView({ panelOpen: true }), "Barra lateral")).toContain(
      'aria-pressed="true"',
    )
    expect(buttonTag(renderView({ panelOpen: false }), "Barra lateral")).toContain(
      'aria-pressed="false"',
    )
  })
})

function fakeBridge(initial: BrowserViewStatus): {
  readonly bridge: BrowserBridge
  readonly calls: string[]
} {
  let status = initial
  const calls: string[] = []
  const bridge: BrowserBridge = {
    async open() {
      calls.push("open")
      status = { open: true, url: "http://127.0.0.1:4401/start" }
      return { ok: true, status }
    },
    async close() {
      calls.push("close")
      status = { open: false }
    },
    async status() {
      calls.push("status")
      return status
    },
  }
  return { bridge, calls }
}

describe("createBrowserToggle", () => {
  it("reads the real embedded browser state through control.ts", async () => {
    const { bridge, calls } = fakeBridge({ open: true, url: "http://127.0.0.1:4401/start" })
    const applied = vi.fn()
    await createBrowserToggle(bridge, applied).refresh()
    expect(calls).toEqual(["status"])
    expect(applied).toHaveBeenLastCalledWith({ open: true, url: "http://127.0.0.1:4401/start" })
  })

  it("opens when unpressed and closes when pressed, applying what status says", async () => {
    const { bridge, calls } = fakeBridge({ open: false })
    const applied = vi.fn()
    const toggle = createBrowserToggle(bridge, applied)

    await toggle.press(false)
    expect(calls[0]).toBe("open")
    expect(applied).toHaveBeenLastCalledWith({ open: true, url: "http://127.0.0.1:4401/start" })

    await toggle.press(true)
    expect(calls).toContain("close")
    expect(applied).toHaveBeenLastCalledWith({ open: false })
  })

  it("applies an unpressed state with a message when there is no bridge", async () => {
    const applied = vi.fn()
    await createBrowserToggle(undefined, applied).refresh()
    const state = applied.mock.lastCall?.[0]
    expect(state.open).toBe(false)
    expect(state.message).toBeTruthy()
  })
})

describe("chat header in the layout", () => {
  function renderLayout(view: View): string {
    return renderToStaticMarkup(
      createElement(ViewProvider, { initialView: view }, createElement(AppLayout)),
    )
  }

  it("sits inside main in chat with the default conversation", () => {
    const html = renderLayout("chat")
    const main = html.slice(html.indexOf('data-slot-name="main"'))
    expect(main).toContain('data-slot-name="chat-header"')
    expect(main.indexOf('data-slot-name="chat-header"')).toBeLessThan(
      main.indexOf('data-slot-name="chat-column"'),
    )
  })

  it("is absent from every other view", () => {
    for (const view of VIEWS) {
      if (view.id === "chat") continue
      expect(renderLayout(view.id)).not.toContain('data-slot-name="chat-header"')
    }
  })
})
