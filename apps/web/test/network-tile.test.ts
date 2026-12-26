import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { PieceNetwork } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { NetworkTile } from "../src/chat/network-tile"

const NETWORKS_DIR = join(import.meta.dirname, "../src/assets/networks")

function render(network: PieceNetwork): string {
  return renderToStaticMarkup(
    createElement(NetworkTile, { network, size: 20, glyph: 13, radius: 6, label: network }),
  )
}

function sources(html: string): string[] {
  return [...html.matchAll(/<img src="([^"]+)"/g)].map((match) =>
    decodeURIComponent((match[1] ?? "").replaceAll("&#x27;", "'")),
  )
}

describe("NetworkTile", () => {
  it.each([
    ["instagram", "viewBox='0 0 1000 1000'"],
    ["facebook", "facebook-logo-secondary"],
    ["linkedin", "linkedin-inbug-white"],
  ] as const)(
    "renders %s from its bundled official asset with no remote URL",
    (network, marker) => {
      const html = render(network)
      const [src, ...rest] = sources(html)
      expect(rest).toEqual([])
      expect(src).toMatch(/^(data:image\/(svg\+xml|png)[,;]|\/)/)
      expect(src).toContain(marker)
      expect(html).not.toMatch(/src="https?:/)
      expect(html).toContain('alt=""')
      expect(html).toContain('aria-hidden="true"')
      expect(html).toContain(`aria-label="${network}"`)
    },
  )

  it("still renders TikTok, whose official kit is pending, without an image or remote URL", () => {
    const html = render("tiktok")
    expect(html).toContain("<svg")
    expect(html).not.toContain("<img")
    expect(html).not.toMatch(/(src|href)="https?:/)
    expect(html).toContain("#18181B")
  })

  it("documents every bundled file in SOURCES.md with the sha256 of its bytes", () => {
    const files = readdirSync(NETWORKS_DIR).filter((name) => /\.(svg|png)$/.test(name))
    const doc = readFileSync(join(NETWORKS_DIR, "SOURCES.md"), "utf8")
    const sections = doc.split(/^## /m).slice(1)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const section = sections.find((text) => text.startsWith(`${file}\n`))
      const hash = createHash("sha256")
        .update(readFileSync(join(NETWORKS_DIR, file)))
        .digest("hex")
      expect(section, file).toBeDefined()
      expect(section).toContain(`sha256: \`${hash}\``)
      expect(section).toMatch(/Source: https:\/\//)
      expect(section).toContain("Downloaded: 2026-12-02")
    }
  })
})
