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
    expect(pageNodes(PAGE, withoutQuery)).toMatchObject({
      truncated: false,
      dialogs: 1,
      nodes: [
        { role: "dialog", name: "Aviso", dialog: 1 },
        { role: "link", name: "Ver", ref: 80, url: "https://www.facebook.com/x", dialog: 1 },
        { role: "button", name: "Crear publicación", ref: 20, states: ["disabled"] },
        { role: "StaticText", name: "Hola" },
        { role: "textbox", name: "", ref: 60 },
      ],
    })
  })

  function dialogPage(role: string, modal: boolean, name = "Aviso"): readonly AxNode[] {
    return [
      { nodeId: "1", role: text("RootWebArea"), childIds: ["2", "3", "4", "9"] },
      { nodeId: "2", role: text("button"), name: text("Crear"), backendDOMNodeId: 20 },
      { nodeId: "3", role: text("dialog"), name: text("Crear publicación"), childIds: ["5"] },
      {
        nodeId: "4",
        role: text(role),
        name: text(name),
        childIds: ["6", "7"],
        properties: [{ name: "modal", value: { value: modal } }],
      },
      { nodeId: "9", role: text("listbox"), childIds: ["8"] },
      { nodeId: "5", role: text("textbox"), name: text("Texto"), backendDOMNodeId: 50 },
      { nodeId: "6", role: text("heading"), name: text("Novedades") },
      { nodeId: "7", role: text("button"), name: text("Cerrar"), backendDOMNodeId: 70 },
      { nodeId: "8", role: text("option"), name: text("Lunes"), backendDOMNodeId: 80 },
    ]
  }

  it.each([
    ["dialog", true],
    ["alertdialog", false],
  ])("marks what is inside a %s and what stays behind it", (role, modal) => {
    expect(pageNodes(dialogPage(role, modal), withoutQuery).nodes).toEqual([
      { role, name: "Aviso", states: ["modal"], dialog: 1 },
      { role: "heading", name: "Novedades", dialog: 1 },
      { role: "button", name: "Cerrar", ref: 70, dialog: 1 },
      { role: "dialog", name: "Crear publicación", dialog: 2, blocked: true },
      { role: "textbox", name: "Texto", ref: 50, dialog: 2, blocked: true },
      { role: "button", name: "Crear", ref: 20, blocked: true },
      { role: "option", name: "Lunes", ref: 80 },
    ])
  })

  it("blocks nothing behind an ordinary dialog and titles one without a name", () => {
    const { nodes } = pageNodes(dialogPage("dialog", false, ""), withoutQuery)
    expect(nodes[0]).toEqual({ role: "dialog", name: "Novedades", dialog: 1 })
    expect(nodes.some(({ blocked }) => blocked === true)).toBe(false)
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
