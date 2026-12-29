import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MISSING_CLIENT } from "../src/clients/client-choice"
import { ConversationProvider, useActiveConversation } from "../src/layout/conversation-context"
import type { ConversationGroup } from "../src/sidebar/conversation"
import { ConversationList } from "../src/sidebar/conversation-list"
import { CONVERSATIONS, GROUPS } from "./clients-fixture"

function renderList(
  activeId: string | null = null,
  folded: readonly string[] = [],
  groups: readonly ConversationGroup[] = GROUPS,
): string {
  return renderToStaticMarkup(
    createElement(ConversationList, {
      groups,
      folded,
      activeId,
      onSelect: () => undefined,
      onFold: () => undefined,
      onNewChat: () => undefined,
    }),
  )
}

function rowOf(html: string, title: string): string {
  const start = html.lastIndexOf("<button", html.indexOf(`>${title}<`))
  return html.slice(start, html.indexOf("</button>", start))
}

describe("ConversationList", () => {
  it("shows each client once, with its chats under it in the given order", () => {
    const html = renderList()
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(GROUPS.length)
    const order = GROUPS.flatMap(({ client, conversations }) => [
      client.name,
      ...conversations.map(({ title }) => title),
    ])
    for (const text of order) expect(html.split(`>${text}<`)).toHaveLength(2)
    const positions = order.map((text) => html.indexOf(`>${text}<`))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it("shows the title, status and time in each row, without the client", () => {
    const html = renderList()
    for (const { client, conversations } of GROUPS) {
      for (const { title, time } of conversations) {
        const row = rowOf(html, title)
        expect(row).toContain(`>${time}<`)
        expect(row).not.toContain(client.name)
      }
    }
    expect(rowOf(html, "Piezas de lanzamiento del curso")).toContain(">Trabajando<")
    expect(rowOf(html, "Copys para campaña de Navidad")).toContain(">Te pregunta<")
    expect(rowOf(html, "Brief de marca personal")).toContain(">En espera<")
    expect(rowOf(html, "Calendario de diciembre")).toContain(">Listo<")
  })

  it("hides the chats of a folded group and tells what happens inside", () => {
    const html = renderList(null, ["gd", "ca", "mp"])
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(GROUPS.length)
    for (const { title } of CONVERSATIONS) expect(html).not.toContain(title)
    expect(rowOf(html, "Gota Dulce")).toContain(">Trabajando<")
    expect(rowOf(html, "Café Andino (prueba QA)")).toContain(">Te pregunta<")
    expect(rowOf(html, "Monte Pardo")).not.toContain("sr-only")
  })

  it("shows one spinning icon in the working section, folded or not", () => {
    const section: ConversationGroup = {
      id: "working",
      section: "working",
      client: { name: "Trabajando", initials: "", color: "" },
      conversations: CONVERSATIONS.filter(
        ({ status }) => status === "working" || status === "input",
      ),
    }
    for (const folded of [[], ["working"]]) {
      const header = rowOf(renderList(null, folded, [section]), "Trabajando")
      expect(header.match(/lucide-loader-circle/g)).toHaveLength(1)
      expect(header.match(/animate-aiv-spin/g)).toHaveLength(1)
      expect(header.match(/>Trabajando</g)).toHaveLength(1)
      expect(header.includes(">Te pregunta<")).toBe(folded.length > 0)
    }
    const client = rowOf(renderList(null, ["gd"]), "Gota Dulce")
    expect(client.match(/animate-aiv-spin/g)).toHaveLength(1)
  })

  it("draws the branch of each chat of a client and ends it at the last one", () => {
    const html = renderList("t8")
    for (const { conversations } of GROUPS) {
      conversations.forEach(({ title }, index) => {
        const end = html.indexOf(`>${title}<`)
        const item = html.slice(html.lastIndexOf("<li", end), end)
        expect(item).toMatch(/<span aria-hidden="true" data-slot-name="client-branch"/)
        expect(item.includes('data-slot-name="client-branch-line"')).toBe(
          index < conversations.length - 1,
        )
      })
    }
    expect(html.match(/data-slot-name="client-branch"/g)).toHaveLength(CONVERSATIONS.length)
    expect(renderList(null, ["gd", "ca", "mp"])).not.toContain("client-branch")
  })

  it("draws no branch in the working section nor in the list without groups", () => {
    for (const section of ["working", "all"] as const) {
      const html = renderList(
        null,
        [],
        [
          {
            id: section,
            section,
            client: { name: "Chats", initials: "", color: "" },
            conversations: CONVERSATIONS,
          },
        ],
      )
      expect(html).toContain(`>${CONVERSATIONS[0]?.title}<`)
      expect(html).not.toContain("client-branch")
    }
  })

  it("offers a new chat for each group except the removed clients", () => {
    const [first] = GROUPS
    if (first === undefined) throw new Error("fixture needs a group")
    expect(renderList()).toContain('aria-label="Nuevo chat: Gota Dulce"')
    expect(renderList(null, [], [{ ...first, id: MISSING_CLIENT }])).not.toContain("Nuevo chat")
  })

  it("marks only the active chat as current", () => {
    const html = renderList("t5")
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(rowOf(html, "Copys para campaña de Navidad")).toContain('aria-current="true"')
    expect(html.match(/before:bg-brand/g)).toHaveLength(1)
    expect(renderList()).not.toContain("aria-current")
  })
})

function ResolvedProbe() {
  return createElement("p", null, useActiveConversation().activeConversationId)
}

describe("conversation context", () => {
  it("exposes the active conversation", () => {
    const html = renderToStaticMarkup(
      createElement(
        ConversationProvider,
        { initialConversationId: "t6" },
        createElement(ResolvedProbe),
      ),
    )
    expect(html).toContain(">t6<")
  })

  it("throws outside the provider", () => {
    expect(() => renderToStaticMarkup(createElement(ResolvedProbe))).toThrow(
      "useActiveConversation must be used inside <ConversationProvider>",
    )
  })
})
