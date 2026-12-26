import { describe, expect, it } from "vitest"

import { type AxNode, pageNodes, withFieldValues } from "../src/browser-snapshot.ts"

const text = (value: string) => ({ value })

const PAGE: readonly AxNode[] = [
  { nodeId: "1", role: text("RootWebArea"), name: text("Meta"), childIds: ["2", "3", "6", "7"] },
  {
    nodeId: "2",
    role: text("button"),
    name: text("  Crear\n publicación "),
    childIds: ["4"],
    backendDOMNodeId: 20,
    properties: [{ name: "disabled", value: { value: true } }],
  },
  { nodeId: "3", role: text("generic"), childIds: ["5"] },
  { nodeId: "4", role: text("StaticText"), name: text("Crear publicación") },
  { nodeId: "5", role: text("StaticText"), name: text("Hola") },
  { nodeId: "6", role: text("textbox"), name: text(""), backendDOMNodeId: 60 },
  { nodeId: "7", role: text("dialog"), name: text("Aviso"), childIds: ["8"] },
  {
    nodeId: "8",
    role: text("link"),
    name: text("Ver"),
    backendDOMNodeId: 80,
    properties: [{ name: "url", value: { value: "https://www.facebook.com/x?token=1" } }],
  },
]

const withoutQuery = (url: string) => url.split("?")[0] ?? ""

describe("a page snapshot", () => {
  it("lists dialogs first, joins labels and cuts the query of a link", () => {
    expect(pageNodes(PAGE, withoutQuery)).toEqual({
      truncated: false,
      nodes: [
        { role: "dialog", name: "Aviso" },
        { role: "link", name: "Ver", ref: 80, url: "https://www.facebook.com/x" },
        { role: "button", name: "Crear publicación", ref: 20, states: ["disabled"] },
        { role: "StaticText", name: "Hola" },
        { role: "textbox", name: "", ref: 60 },
      ],
    })
  })

  it("says when it was cut", () => {
    const many = Array.from({ length: 300 }, (_, index) => ({
      nodeId: `n${index}`,
      role: text("StaticText"),
      name: text("x".repeat(400)),
    }))
    const root = { nodeId: "1", role: text("RootWebArea"), childIds: many.map((n) => n.nodeId) }
    const read = pageNodes([root, ...many], withoutQuery)
    expect(read.truncated).toBe(true)
    expect(read.nodes.length).toBeLessThan(300)
  })

  it("adds the value of a field", () => {
    const nodes = [{ role: "textbox", name: "Texto", ref: 60 }]
    expect(withFieldValues(nodes, new Map([[60, "Hola"]]))[0]).toEqual({
      ...nodes[0],
      value: "Hola",
    })
  })
})
