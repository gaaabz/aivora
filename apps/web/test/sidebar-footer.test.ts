import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { AppLayout } from "../src/layout/app-layout"
import { ViewProvider } from "../src/layout/view-context"
import type { Conversation, ConversationStatus } from "../src/sidebar/conversation"
import { SidebarFooter, summarizeStatuses } from "../src/sidebar/sidebar-footer"
import { CONVERSATIONS } from "./clients-fixture"

function withStatuses(statuses: readonly ConversationStatus[]): readonly Conversation[] {
  return statuses.map((status, index) => ({
    id: `c${index}`,
    title: `c${index}`,
    time: "1h",
    status,
    providers: [],
  }))
}

describe("summarizeStatuses", () => {
  it("matches the fixture counts", () => {
    expect(summarizeStatuses(CONVERSATIONS)).toBe("1 trabajando · 1 te pregunta · 2 en espera")
  })

  it("omits zero counts", () => {
    expect(summarizeStatuses(withStatuses(["done", "waiting", "done"]))).toBe("1 en espera")
    expect(summarizeStatuses(withStatuses(["done"]))).toBe("")
    expect(summarizeStatuses([])).toBe("")
  })

  it("changes when a conversation changes status", () => {
    expect(summarizeStatuses(withStatuses(["working", "waiting"]))).toBe(
      "1 trabajando · 1 en espera",
    )
    expect(summarizeStatuses(withStatuses(["working", "input"]))).toBe(
      "1 trabajando · 1 te pregunta",
    )
  })
})

describe("SidebarFooter", () => {
  it("renders the separator and the summary, without buttons that do nothing", () => {
    const html = renderToStaticMarkup(
      createElement(SidebarFooter, { conversations: CONVERSATIONS }),
    )
    expect(html).toContain('data-slot="separator"')
    expect(html).toContain("1 trabajando · 1 te pregunta · 2 en espera")
    expect(html).not.toContain("<button")
  })

  it("is mounted at the bottom of the sidebar", () => {
    const chat = renderToStaticMarkup(
      createElement(ViewProvider, { initialView: "chat" }, createElement(AppLayout)),
    )
    const sidebar = chat.slice(chat.indexOf('data-slot-name="sidebar"'), chat.indexOf("</aside>"))
    expect(sidebar.indexOf('data-slot-name="sidebar-footer"')).toBeGreaterThan(
      sidebar.indexOf("Cargando chats…"),
    )
  })
})
