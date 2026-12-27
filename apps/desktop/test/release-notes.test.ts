import { describe, expect, it } from "vitest"
import { releaseNotes } from "../src/release-notes.ts"

describe("the notes of a release", () => {
  it("are read as plain text, in the order they were written", () => {
    const html = `<h2>What's Changed</h2><ul><li>Botón <strong>nuevo</strong></li>
      <li>Arreglo en <a href="https://example.com">Vídeo</a> &amp; audio</li></ul>
      <script>alert(1)</script><p>Full Changelog: v1...v2</p>`
    const { items } = releaseNotes(html)
    expect(items.slice(0, 2)).toEqual(["Botón nuevo", "Arreglo en Vídeo & audio"])
    expect(items.join()).not.toMatch(/<|https:/)
  })

  it("shows eight at most and says how many there are", () => {
    const { items, totalItems } = releaseNotes(
      Array.from({ length: 11 }, (_, index) => `- Cambio ${index + 1}`).join("\n"),
    )
    expect(items).toHaveLength(8)
    expect(items[0]).toBe("Cambio 1")
    expect(totalItems).toBe(11)
  })

  it("cuts a long one and accepts a release without notes", () => {
    expect(releaseNotes("a".repeat(500)).items[0]).toHaveLength(220)
    for (const nothing of [null, undefined, "", [{ version: "1", note: "x" }]]) {
      expect(releaseNotes(nothing)).toEqual({ items: [], totalItems: 0 })
    }
  })
})
