import type { BrandDraft, BrandSheet, BrandValue, TurnItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { LiveBrandCardView, withBrandRow } from "../src/chat/live-brand"
import type { ProviderRow } from "../src/chat/model/rows"
import {
  contentOf,
  ownReferences,
  proposalSummary,
  sourceText,
  substituteText,
} from "../src/clients/brand/brand-model"
import { withAnswer } from "../src/clients/brand/brand-store"
import { BrandView } from "../src/clients/brand/brand-view"

const RED: BrandValue = { kind: "color", hex: "#E0452B", text: "Titulares" }
const REFERENCE: BrandValue = {
  kind: "reference",
  imageId: "r1",
  source: "own",
  network: "instagram",
  text: "Hola",
}
const LETTER = {
  kind: "font",
  role: "body",
  family: "Montserrat",
  seen: "Poppins",
  text: "",
} as const
const draft = (value: BrandValue): BrandDraft => ({
  value,
  evidence: { images: ["r1"], person: false },
})
const EMPTY: BrandSheet = {
  clientId: "sol",
  revision: 1,
  items: [],
  proposals: [],
  doubts: [],
  fonts: [],
  versions: [],
}
const PROPOSED: BrandSheet = {
  ...EMPTY,
  proposals: [
    { id: "p1", draft: draft(RED) },
    { id: "p2", draft: draft(REFERENCE) },
    { id: "p3", draft: draft(LETTER) },
  ],
  doubts: ["¿Cuál es la letra?"],
}
const CONFIRMED: BrandSheet = {
  ...EMPTY,
  items: [
    { id: "i1", ...draft(RED) },
    { id: "i2", ...draft(REFERENCE) },
  ],
  versions: [{ at: "2026-12-20T15:30:00.000Z", count: 1 }],
}

const view = (sheet: BrandSheet): string =>
  renderToStaticMarkup(
    createElement(BrandView, {
      name: "Sol",
      sheet,
      busy: false,
      act: async () => true,
      onTalk: vi.fn(),
      onFiles: vi.fn(),
      onFont: vi.fn(),
      onCheck: vi.fn(),
    }),
  )

describe("the brand view", () => {
  it("starts with one invitation and no form", () => {
    const html = view(EMPTY)
    expect(html).toContain("Contarlo en el chat")
    expect(html).not.toContain("<textarea")
    expect(html).not.toContain("Así es")
  })

  it("shows a first proposal whole, with one answer and its doubts", () => {
    const html = view(PROPOSED)
    expect(html).toContain("Así es")
    expect(html).toContain("1 color · 1 letra · 1 referencia")
    expect(html).toContain("¿Cuál es la letra?")
    expect(html).toContain("En 1 de 1 publicaciones")
    expect(html).toContain("Aceptar: #E0452B")
    expect(html).toContain("Descartar: #E0452B")
    expect(html).toContain("«Poppins»")
    expect(html).not.toContain("Ya confirmado")
  })

  it("shows what a change replaces and keeps the confirmed value below", () => {
    const html = view({
      ...CONFIRMED,
      proposals: [
        { id: "p1", target: "i1", draft: draft({ ...RED, hex: "#D0351B" }) },
        { id: "p2", target: "i2" },
      ],
    })
    expect(html).toContain("2 cambios")
    expect(html).toMatch(/<del[^>]*>#E0452B<\/del>/)
    expect(html).toContain("Corregir: #D0351B")
    expect(html).toContain("Corregir: #E0452B")
    expect(html).toContain("Ya confirmado")
    expect(html).toContain("Volver a la versión anterior")
  })
})

describe("the brand model", () => {
  it("ignores a removal of something that is gone", () => {
    expect(contentOf({ ...EMPTY, proposals: [{ id: "p", target: "gone" }] }).proposed).toEqual([])
  })

  it("says where each value comes from", () => {
    const own = ownReferences(PROPOSED)
    expect(sourceText({ images: ["r1", "x"], person: false }, own)).toBe("En 1 de 1 publicaciones")
    expect(sourceText({ images: [], person: true }, own)).toBe("Lo dijiste tú")
  })

  it("counts changes as changes", () => {
    const { proposed } = contentOf(PROPOSED)
    expect(proposalSummary(proposed, true)).toBe("3 cambios")
  })

  it("warns about a similar font until its file arrives", () => {
    const own = {
      id: "f",
      name: "f.ttf",
      family: "Montserrat",
      weight: "400",
      style: "normal",
      own: true,
    } as const
    expect(substituteText(LETTER, [])).toContain("Poppins")
    expect(substituteText(LETTER, [own])).toBeUndefined()
  })

  it("never goes back to an older sheet and keeps it when a request fails", () => {
    const now = { busy: true, sheet: { ...EMPTY, revision: 3 } }
    expect(withAnswer(now, { sheet: EMPTY }).sheet?.revision).toBe(3)
    expect(withAnswer(now, { error: "x", message: "No se pudo" })).toEqual({
      sheet: now.sheet,
      busy: false,
      message: "No se pudo",
    })
  })
})

describe("the brand card of the chat", () => {
  const item = (id: string, status: string) =>
    ({ id, type: "dynamic_tool", name: "mcp__aivora_app__propose_brand", status }) as TurnItem
  const group = (id: string) =>
    ({ kind: "provider-work-group", id: `g-${id}`, entries: [{ id }] }) as unknown as ProviderRow

  it("appears once, after the last proposal that worked", () => {
    const rows = [group("a"), group("b"), group("c")]
    const items = [item("a", "completed"), item("b", "completed"), item("c", "failed")]
    expect(withBrandRow(rows, items, "sol").map(({ kind }) => kind)).toEqual([
      "provider-work-group",
      "provider-work-group",
      "provider-brand",
      "provider-work-group",
    ])
    expect(withBrandRow(rows, items, undefined)).toBe(rows)
    expect(withBrandRow(rows, [], "sol")).toBe(rows)
  })

  it("asks once and then only offers to look", () => {
    const card = (sheet: BrandSheet) =>
      renderToStaticMarkup(
        createElement(LiveBrandCardView, {
          sheet,
          busy: false,
          onAccept: vi.fn(),
          onOpen: vi.fn(),
        }),
      )
    expect(card(PROPOSED)).toContain("Así es")
    expect(card(CONFIRMED)).toContain("Marca al día")
    expect(card(CONFIRMED)).not.toContain("Así es")
  })
})
