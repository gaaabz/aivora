import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { AppLayout } from "../src/layout/app-layout"
import { SidebarHeader } from "../src/layout/sidebar-header"
import { ViewProvider } from "../src/layout/view-context"
import { VIEWS, type View } from "../src/layout/views"

function renderLayout(view: View): string {
  return renderToStaticMarkup(
    createElement(ViewProvider, { initialView: view }, createElement(AppLayout)),
  )
}

describe("SidebarHeader", () => {
  it("is one row: the search, then the filter and then an icon for the new chat", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarHeader, null, createElement("i", null, "filtro")),
    )
    const order = [">Buscar<", ">filtro<", 'aria-label="Nuevo chat"'].map((text) =>
      html.indexOf(text),
    )
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(html).not.toMatch(/Nuevo chat</)
  })

  it("shows the search shortcut of each platform", () => {
    const hint = (platform: string): string =>
      renderToStaticMarkup(createElement(SidebarHeader, { platform }))
    expect(hint("Win32")).toContain(">Ctrl+K<")
    expect(hint("Win32")).not.toContain("⌘")
    expect(hint("MacIntel")).toContain(">⌘K<")
  })
})

describe("sidebar header in the layout", () => {
  it("offers the new chat, the search and the client filter in every view except the calendar", () => {
    for (const view of VIEWS) {
      const html = renderLayout(view.id)
      const start = html.indexOf('data-slot-name="sidebar"')
      expect(start === -1).toBe(view.id === "contenido")
      if (start === -1) continue
      const sidebar = html.slice(start, html.indexOf("</aside>", start))
      expect(sidebar).toContain("Nuevo chat")
      expect(sidebar).toContain('aria-label="Buscar"')
      expect(sidebar).toContain('aria-label="Filtrar por cliente: Todos los clientes"')
      expect(sidebar).not.toContain("Añadir cliente")
      expect(sidebar).not.toContain(">Clientes<")
    }
  })
})
