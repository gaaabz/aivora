import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Titlebar } from "../src/layout/titlebar"

function render(): string {
  return renderToStaticMarkup(createElement(Titlebar))
}

describe("Titlebar", () => {
  it("renders the Aivora wordmark with the isotype", () => {
    const html = render()
    expect(html).toContain('data-slot-name="titlebar"')
    expect(html).toContain(">Aivora<")
    expect(html).toContain("<img")
  })

  it("is a drag region that leaves the window buttons to the system", () => {
    const html = render()
    expect(html).toContain("[-webkit-app-region:drag]")
    expect(html).toContain("env(titlebar-area-width,100%)")
    expect(html).not.toContain("<button")
  })
})
