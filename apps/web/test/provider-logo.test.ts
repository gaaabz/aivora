import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ProviderLogo } from "../src/layout/provider-logo"

function sources(html: string): string[] {
  return [...html.matchAll(/<img src="([^"]+)"/g)].map((match) =>
    decodeURIComponent((match[1] ?? "").replaceAll("&#x27;", "'")),
  )
}

function render(provider: "claude" | "codex" | "gemini" | "opencode", tile?: boolean): string {
  return renderToStaticMarkup(createElement(ProviderLogo, { provider, size: 20, tile }))
}

describe("ProviderLogo", () => {
  it.each([
    ["claude", "viewBox='0 0 94 94'"],
    ["codex", "viewBox='0 0 716 716'"],
    ["gemini", "<title>Gemini</title>"],
    ["opencode", "viewBox='0 0 240 300'"],
  ] as const)("renders %s from its bundled asset with no remote URL", (provider, marker) => {
    const html = render(provider)
    const [src, ...rest] = sources(html)
    expect(rest).toEqual([])
    expect(src).toMatch(/^(data:image\/svg\+xml,|\/)/)
    expect(src).toContain(marker)
    expect(html).not.toMatch(/src="https?:/)
    expect(html).toContain(`aria-label="${provider}"`)
  })

  it("draws Claude without a tile", () => {
    expect(render("claude")).toContain("background:transparent")
  })

  it("draws OpenAI as provided on the #26262A tile, without a CSS filter", () => {
    const html = render("codex")
    expect(html).not.toContain("filter")
    expect(html).toContain("var(--ink-500)")
  })

  it("scales the Blossom so its glyph fills the box as much as in T3 Code", () => {
    const blossomFill = 354.67 / 716
    const t3Fill = 400.39 / 411
    const scale = Number(/transform:scale\(([\d.]+)\)/.exec(render("codex"))?.[1])
    expect(blossomFill * scale).toBeCloseTo(t3Fill, 2)
    for (const provider of ["claude", "gemini", "opencode"] as const) {
      expect(render(provider)).not.toContain("transform")
    }
  })

  it("draws Gemini on the blue tint", () => {
    expect(render("gemini")).toContain("rgba(66,133,244,0.14)")
  })

  it("renders the official OpenCode symbol as an image on the ink tile", () => {
    const html = render("opencode")
    expect(html).toContain("<img")
    expect(html).not.toContain(">OC<")
    expect(html).toContain("var(--ink-50)")
    expect(html).not.toContain("filter")
  })

  it("drops the tile when tile is false", () => {
    expect(render("gemini", false)).toContain("background:transparent")
  })

  it("fills the whole slot with the glyph when tile is false", () => {
    for (const provider of ["claude", "codex", "gemini", "opencode"] as const) {
      expect(render(provider, false)).toContain('width="20" height="20"')
    }
  })

  it("keeps the glyph inset inside the tile when tile is true", () => {
    expect(render("gemini", true)).toContain('width="13" height="13"')
  })
})
