import type { BrowserBridge, BrowserOpenOutcome, BrowserViewStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { navigateBrowser, toggleBrowser } from "../src/browser/control"
import {
  type BrowserPanelState,
  closedPanel,
  INITIAL_PANEL,
  mergeControl,
  reloaded,
  submitted,
  toggled,
  toggledLocal,
  withBlocked,
  withScheme,
} from "../src/browser/panel"
import { BROWSER_PANEL, BrowserPanelView, contentBoundsOf } from "../src/chat/browser-panel"
import { AppLayout, conversationClientId } from "../src/layout/app-layout"
import { ViewProvider } from "../src/layout/view-context"
import { VIEWS } from "../src/layout/views"

function renderPanel(overrides: Partial<Parameters<typeof BrowserPanelView>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(BrowserPanelView, {
      draft: "",
      url: "",
      reloads: 0,
      embedded: true,
      message: null,
      onDraftChange: () => undefined,
      onGo: () => undefined,
      onReload: () => undefined,
      onExternal: () => undefined,
      onClose: () => undefined,
      ...overrides,
    }),
  )
}

function renderLayout(initialBrowserOpen: boolean, view = "chat"): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      { initialView: view as (typeof VIEWS)[number]["id"] },
      createElement(AppLayout, { initialBrowserOpen }),
    ),
  )
}

function fakeBridge(open: (url?: string) => BrowserOpenOutcome): {
  readonly bridge: BrowserBridge
  readonly calls: string[]
} {
  const calls: string[] = []
  let status: BrowserViewStatus = { open: true, url: "https://previous.test/" }
  const bridge: BrowserBridge = {
    async open(url) {
      calls.push(`open:${url}`)
      const outcome = open(url)
      status = outcome.ok ? outcome.status : { open: false }
      return outcome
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

describe("withScheme", () => {
  it("prepends https:// to an address without scheme", () => {
    expect(withScheme("example.com")).toBe("https://example.com")
    expect(withScheme("  example.com/a?b=1  ")).toBe("https://example.com/a?b=1")
  })

  it("keeps an explicit http or https scheme, whatever its case", () => {
    expect(withScheme("http://example.com")).toBe("http://example.com")
    expect(withScheme("HTTPS://example.com")).toBe("HTTPS://example.com")
  })

  it("returns null for an empty address", () => {
    expect(withScheme("")).toBeNull()
    expect(withScheme("   ")).toBeNull()
  })
})

describe("panel state", () => {
  it("starts closed and empty", () => {
    expect(INITIAL_PANEL).toEqual({
      open: false,
      url: "",
      draft: "",
      reloads: 0,
      message: null,
      blocked: [],
    })
  })

  it("navigates to https:// when the typed address has no scheme", () => {
    const next = submitted({ ...INITIAL_PANEL, open: true, draft: "example.com" })
    expect(next).not.toBeNull()
    expect(next?.url).toBe("https://example.com")
    expect(next?.draft).toBe("https://example.com")
  })

  it("ignores an empty submit", () => {
    expect(submitted({ ...INITIAL_PANEL, open: true, draft: "  " })).toBeNull()
  })

  it("toggles the embedded panel and keeps what was typed when it closes", () => {
    const opened = toggledLocal({
      ...INITIAL_PANEL,
      url: "https://a.test",
      draft: "https://a.test",
    })
    expect(opened.open).toBe(true)
    const closed = toggledLocal(opened)
    expect(closed.open).toBe(false)
    expect(closed.url).toBe("https://a.test")
  })

  it("reloads by bumping the counter", () => {
    expect(reloaded(INITIAL_PANEL).reloads).toBe(1)
  })

  it("closes without losing the address", () => {
    const state: BrowserPanelState = { ...INITIAL_PANEL, open: true, url: "https://a.test" }
    expect(closedPanel(state)).toEqual({ ...state, open: false })
  })

  it("takes open, url and refusal from the bridge's answer", () => {
    const merged = mergeControl(INITIAL_PANEL, { open: true, url: "https://b.test/" })
    expect(merged).toMatchObject({ open: true, url: "https://b.test/", message: null })
    const refused = mergeControl(merged, { open: false, message: "origen bloqueado" })
    expect(refused).toMatchObject({
      open: false,
      url: "https://b.test/",
      message: "origen bloqueado",
    })
  })
})

describe("blocked sites", () => {
  it("lists each blocked origin once and forgets them on the next address", () => {
    const once = withBlocked(INITIAL_PANEL, "https://a.test")
    const twice = withBlocked(withBlocked(once, "https://a.test"), "https://b.test")
    expect(twice.blocked).toEqual(["https://a.test", "https://b.test"])
    expect(submitted({ ...twice, draft: "c.test" })?.blocked).toEqual([])
  })

  it("shows them for review as text, without a way to open them", () => {
    const html = renderPanel({ embedded: false, blocked: ["https://a.test", "https://b.test"] })
    expect(html).toContain('role="alert"')
    expect(html).toContain("https://a.test, https://b.test")
    expect(html).not.toMatch(/(src|href)="https:/)
  })

  it("opens the panel to show why the browser did not open", () => {
    expect(toggled(INITIAL_PANEL, { open: false, message: "Meta no está activado" })).toMatchObject(
      {
        open: true,
        message: "Meta no está activado",
      },
    )
    expect(toggled(INITIAL_PANEL, { open: false }).open).toBe(false)
  })
})

describe("the client of the browser", () => {
  it("is the conversation's client, or the picked one before the first message", () => {
    expect(conversationClientId({ clientId: "a" }, { id: "b" })).toBe("a")
    expect(conversationClientId({}, { id: "b" })).toBeUndefined()
    expect(conversationClientId(undefined, { id: "b" })).toBe("b")
    expect(conversationClientId(undefined, null)).toBeUndefined()
  })

  it("travels with every open", async () => {
    const opened: unknown[] = []
    const bridge: BrowserBridge = {
      open: async (url, clientId) => {
        opened.push([url, clientId])
        return { ok: true, status: { open: true } }
      },
      close: async () => undefined,
      status: async () => ({ open: true }),
    }
    await toggleBrowser(bridge, false, "a")
    await navigateBrowser(bridge, "https://example.com", "a")
    expect(opened).toEqual([
      [undefined, "a"],
      ["https://example.com", "a"],
    ])
  })
})

describe("navigateBrowser", () => {
  it("closes the open view and opens the typed URL, answering with status", async () => {
    const { bridge, calls } = fakeBridge((url) => ({
      ok: true,
      status: { open: true, ...(url === undefined ? {} : { url }) },
    }))
    const state = await navigateBrowser(bridge, "https://example.com")
    expect(calls).toEqual(["close", "open:https://example.com", "status"])
    expect(state).toEqual({ open: true, url: "https://example.com" })
  })

  it("carries main's refusal verbatim", async () => {
    const { bridge } = fakeBridge(() => ({
      ok: false,
      refusal: { code: "origin_not_allowed", message: "origen no permitido: evil.test" },
    }))
    const state = await navigateBrowser(bridge, "https://evil.test")
    expect(state.open).toBe(false)
    expect(state.message).toBe("origen no permitido: evil.test")
  })

  it("answers with a message when there is no bridge", async () => {
    const state = await navigateBrowser(undefined, "https://example.com")
    expect(state.open).toBe(false)
    expect(state.message).toBeTruthy()
  })
})

describe("BrowserPanelView", () => {
  it("shows the design's copy verbatim and the three labelled actions", () => {
    const html = renderPanel()
    expect(html).toContain('data-slot-name="browser-panel"')
    expect(html).toContain('placeholder="Escribe una URL…"')
    expect(html).toContain(
      "Escribe una dirección arriba para navegar sin salir de Aivora. Algunos sitios bloquean su vista embebida.",
    )
    for (const label of ["Recargar", "Abrir en pestaña nueva", "Cerrar"]) {
      expect(html).toMatch(new RegExp(`<button[^>]*aria-label="${label}"`))
    }
  })

  it("keeps its copy", () => {
    expect(BROWSER_PANEL.placeholder).toBe("Escribe una URL…")
    expect(BROWSER_PANEL.empty).toBe(
      "Escribe una dirección arriba para navegar sin salir de Aivora. Algunos sitios bloquean su vista embebida.",
    )
  })

  it("is 520 px wide and draws no iframe without an address", () => {
    const html = renderPanel()
    expect(html).toMatch(/<aside class="[^"]*\bw-130\b/)
    expect(html).not.toContain("<iframe")
  })

  it("embeds the address in an iframe when there is no bridge", () => {
    const html = renderPanel({ url: "https://example.com", draft: "https://example.com" })
    expect(html).toContain('src="https://example.com"')
  })

  it("does not embed when the bridge owns the view", () => {
    expect(renderPanel({ url: "https://example.com", embedded: false })).not.toContain("<iframe")
  })

  it("shows the refusal from the bridge", () => {
    expect(renderPanel({ message: "origen no permitido: evil.test" })).toContain(
      "origen no permitido: evil.test",
    )
  })

  it("uses no emoji and no remote assets", () => {
    const html = renderPanel({ url: "https://example.com" })
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u)
    expect(html).not.toMatch(/<(img|link|script)[^>]*(src|href)="https?:/)
  })
})

describe("browser panel in the layout", () => {
  it("is absent until the header button opens it", () => {
    expect(renderLayout(false)).not.toContain('data-slot-name="browser-panel"')
  })

  it("sits beside main, never inside it, so no other right panel is covered", () => {
    const html = renderLayout(true)
    const panel = html.indexOf('data-slot-name="browser-panel"')
    const main = html.indexOf('data-slot-name="main"')
    expect(panel).toBeGreaterThan(main)
    expect(html.slice(main, panel)).toContain("</main>")
  })

  it("only appears in the chat view", () => {
    for (const view of VIEWS) {
      expect(renderLayout(true, view.id).includes('data-slot-name="browser-panel"')).toBe(
        view.id === "chat",
      )
    }
  })

  it("reflects the open panel as the pressed header button", () => {
    const pressed = (html: string): string | undefined =>
      html.match(/<button[^>]*aria-label="Navegador"[^>]*>/)?.[0]
    expect(pressed(renderLayout(true))).toContain('aria-pressed="true"')
    expect(pressed(renderLayout(false))).toContain('aria-pressed="false"')
  })
})

describe("contentBoundsOf", () => {
  const viewport = { width: 1280, height: 800 }

  it("rounds the content area to whole pixels", () => {
    expect(contentBoundsOf({ left: 759.6, top: 44.2, right: 1280, bottom: 800 }, viewport)).toEqual(
      { x: 760, y: 44, width: 520, height: 756 },
    )
  })

  it("keeps the bounds inside the window", () => {
    expect(contentBoundsOf({ left: -10, top: -4, right: 1300.4, bottom: 820 }, viewport)).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    })
    expect(contentBoundsOf({ left: 1400, top: 900, right: 1500, bottom: 950 }, viewport)).toEqual({
      x: 1280,
      y: 800,
      width: 0,
      height: 0,
    })
  })
})
