import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AppLayout } from "../src/layout/app-layout"
import { ViewProvider } from "../src/layout/view-context"
import { VIEWS, type View } from "../src/layout/views"

function render(initialView?: View): string {
  return renderToStaticMarkup(
    createElement(
      ViewProvider,
      initialView === undefined ? {} : { initialView },
      createElement(AppLayout),
    ),
  )
}

describe("AppLayout", () => {
  it("defaults to the chat view with its sidebar and empty chat column shell", () => {
    const html = render()
    expect(html).toContain('data-view="chat"')
    expect(html).toContain('data-slot-name="sidebar"')
    expect(html).toContain('data-slot-name="chat-column"')
    expect(html).not.toContain('data-slot-name="placeholder"')
  })

  it("does not mount the example-flow switcher in the chat view", () => {
    const html = render()
    expect(html).toContain('data-slot-name="chat-column"')
    expect(html).not.toContain("Ver flujo de ejemplo")
    expect(html).not.toContain("Ver flujo completo")
    expect(html).not.toContain('data-screen-label="Flow examples"')
  })

  it("always renders the titlebar, rail and main slots", () => {
    for (const view of VIEWS) {
      const html = render(view.id)
      expect(html).toContain('data-slot-name="titlebar"')
      expect(html).toContain('data-slot-name="rail"')
      expect(html).toContain('data-slot-name="main"')
      expect(html).toContain("Aivora")
    }
  })

  it("renders the sidebar in every view except the calendar", () => {
    for (const view of VIEWS) {
      expect(render(view.id).includes('data-slot-name="sidebar"')).toBe(view.id !== "content")
    }
  })

  it("mounts the library and the task list in their views", () => {
    for (const id of ["library", "tasks"] as const) {
      const html = render(id)
      expect(html).toContain(`data-view="${id}"`)
      expect(html).toContain(`data-slot-name="${id}"`)
      expect(html).not.toContain('data-slot-name="placeholder"')
      expect(html).not.toContain('data-slot-name="chat-column"')
    }
  })

  it("lists the four views in rail order with chat first", () => {
    expect(VIEWS.map((view) => view.id)).toEqual(["chat", "content", "library", "tasks"])
  })

  describe("on a phone", () => {
    const screen = (matches: boolean) => {
      vi.stubGlobal("aivora", { mediaUrl: async () => "" })
      vi.stubGlobal("matchMedia", () => ({ matches }))
    }
    afterEach(() => vi.unstubAllGlobals())

    it("keeps the chats and the sections behind a button in every view", () => {
      screen(true)
      for (const { id, label } of VIEWS) {
        const html = render(id)
        expect(html).toContain('aria-label="Abrir chats y secciones"')
        expect(html).not.toContain('data-slot-name="rail"')
        expect(html).not.toContain('data-slot-name="sidebar"')
        if (id !== "chat") expect(html).toContain(`${label}</h1>`)
      }
    })

    it("does not change a wide browser or a narrow window of the computer", () => {
      screen(false)
      expect(render()).toContain('data-slot-name="sidebar"')
      vi.unstubAllGlobals()
      vi.stubGlobal("matchMedia", () => ({ matches: true }))
      expect(render()).toContain('data-slot-name="sidebar"')
      expect(render()).not.toContain("Abrir chats y secciones")
    })
  })
})
