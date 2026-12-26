import type { CapturedPost } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  BrandCaptureBar,
  BrandCaptureChoice,
  type BrandCaptureProps,
  resultLines,
} from "../src/chat/brand-capture"

const post = (change: Partial<CapturedPost> = {}): CapturedPost => ({
  image: "aa",
  text: "Hoy hay pan",
  link: "https://www.instagram.com/p/A/",
  gaps: [],
  ...change,
})
const NONE = { saved: [], completed: 0, repeated: 0 }

function bar(change: Partial<BrandCaptureProps> = {}): string {
  const nothing = (): void => undefined
  return renderToStaticMarkup(
    createElement(BrandCaptureBar, {
      source: "own",
      busy: false,
      choice: null,
      result: null,
      onSource: nothing,
      onCapture: nothing,
      onPick: nothing,
      onSave: nothing,
      onCancel: nothing,
      onUpdate: nothing,
      onDismiss: nothing,
      ...change,
    }),
  )
}

describe("saving in the brand from the browser", () => {
  it("offers one press, for the client by default", () => {
    const html = bar()
    expect(html).toContain("Guardar en la marca")
    expect(html).toMatch(/aria-checked="true"[^>]*>Del cliente/)
  })

  it("offers to update the brand only when something was saved", () => {
    expect(bar({ result: { ...NONE, saved: [post()] } })).toContain("Actualizar la marca")
    expect(bar({ result: { ...NONE, repeated: 1 } })).not.toContain("Actualizar la marca")
  })

  it("says what is missing instead of inventing it", () => {
    expect(resultLines({ ...NONE, saved: [post({ gaps: ["image", "text", "link"] })] })).toEqual([
      "Guardada en la marca.",
      "No reconocí la imagen, así que guardé una captura de lo que se ve.",
      "Falta el texto original y el enlace.",
    ])
    expect(
      resultLines({
        saved: [post(), post({ gaps: ["text"] })],
        completed: 0,
        repeated: 1,
        problem: "Lleno.",
      }),
    ).toEqual([
      "2 publicaciones guardadas en la marca.",
      "Ya estaba en la marca.",
      "1 sin texto original. Para añadirlo, abre la publicación y guárdala otra vez.",
      "Lleno.",
    ])
  })

  it("shows only the visible thumbnails and counts the chosen ones", () => {
    const choice = {
      network: "instagram",
      posts: [post(), post({ link: "https://www.instagram.com/p/B/", text: "" })],
      picked: new Set([1]),
    } as const
    const html = renderToStaticMarkup(
      createElement(BrandCaptureChoice, { choice, busy: false, onPick: () => undefined }),
    )
    expect(html.match(/<img/g)).toHaveLength(2)
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="Publicación 2: sin texto"/)
    expect(bar({ choice })).toContain("Guardar 1")
    expect(bar({ choice: { ...choice, picked: new Set() } })).toMatch(/disabled=""[^>]*>Guardar</)
  })
})
