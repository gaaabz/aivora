import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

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
    expect(html).not.toContain('data-screen-label="Ejemplos de flujo"')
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
      expect(render(view.id).includes('data-slot-name="sidebar"')).toBe(view.id !== "contenido")
    }
  })

  it("mounts the library in graficas and the task list in tareas", () => {
    for (const [id, slot] of [
      ["graficas", "library"],
      ["tareas", "tasks"],
    ] as const) {
      const html = render(id)
      expect(html).toContain(`data-view="${id}"`)
      expect(html).toContain(`data-slot-name="${slot}"`)
      expect(html).not.toContain('data-slot-name="placeholder"')
      expect(html).not.toContain('data-slot-name="chat-column"')
    }
  })

  it("lists the four views in rail order with chat first", () => {
    expect(VIEWS.map((view) => view.id)).toEqual(["chat", "contenido", "graficas", "tareas"])
  })
})
