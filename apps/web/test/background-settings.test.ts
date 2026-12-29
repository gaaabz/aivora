import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { BackgroundRows, readBackgroundBridge } from "../src/settings/panes/background-section"

function render(trayAvailable: boolean, failed = false): string {
  return renderToStaticMarkup(
    createElement(BackgroundRows, {
      state: { keepInTray: true, preventSleep: false, trayAvailable },
      failed,
      onChange: () => undefined,
    }),
  )
}

describe("background settings", () => {
  it("shows both settings with their stored values", () => {
    const html = render(true)
    expect(html).toContain("Seguir en la bandeja al cerrar")
    expect(html).toContain("Evitar que la PC se suspenda")
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
    expect(html.match(/aria-checked="false"/g)).toHaveLength(1)
    expect(html).not.toContain('role="alert"')
  })

  it("hides the tray setting where there is no tray", () => {
    const html = render(false)
    expect(html).not.toContain("bandeja")
    expect(html).toContain("Evitar que la PC se suspenda")
  })

  it("says when a change was not saved", () => {
    expect(render(true, true)).toContain('role="alert"')
  })

  it("needs the desktop bridge", () => {
    expect(readBackgroundBridge(undefined)).toBeUndefined()
    expect(readBackgroundBridge({})).toBeUndefined()
  })
})
