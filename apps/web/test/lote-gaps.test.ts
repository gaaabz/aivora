import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { slideOf, withSlide } from "../src/chat/lote-fix"
import { PieceMediaFrame } from "../src/chat/piece-media"
import { suggestedTags } from "../src/lotes/piece-drafts"
import { piece } from "./lotes-fixture"

const IMAGE = {
  id: "i1",
  type: "image",
  mime: "image/png",
  width: 1080,
  height: 1350,
} as const

describe("the slide of a change", () => {
  it("goes in front of the request, once, and can be taken out", () => {
    const second = withSlide("más contraste", "2")
    expect(second).toBe("Diapositiva 2: más contraste")
    expect(slideOf(second)).toBe("2")
    expect(withSlide(second, "3")).toBe("Diapositiva 3: más contraste")
    expect(withSlide(second, "")).toBe("más contraste")
    expect(slideOf("más contraste")).toBe("")
  })
})

describe("suggestedTags", () => {
  it("offers what other pieces of the same client use, the most used first", () => {
    const current = piece({ id: "a", hashtags: ["#Lima"] })
    const pieces = [
      current,
      piece({ id: "b", hashtags: ["#lima", "#cafe"] }),
      piece({ id: "c", hashtags: ["#navidad", "#Cafe"] }),
      piece({ id: "d", hashtags: ["#navidad", "#cafe"] }),
      piece({ id: "e", clientId: "gd", hashtags: ["#react"] }),
    ]
    expect(suggestedTags(pieces, current, current.hashtags)).toEqual(["#cafe", "#navidad"])
  })
})

describe("the enlarged piece", () => {
  it("is offered in the detail and not in a thumbnail", () => {
    const target = piece({ media: [IMAGE] })
    const frame = (still: boolean): string =>
      renderToStaticMarkup(createElement(PieceMediaFrame, { piece: target, still }))
    expect(frame(false)).toContain("Ampliar la imagen")
    expect(frame(true)).not.toContain("Ampliar")
  })
})
