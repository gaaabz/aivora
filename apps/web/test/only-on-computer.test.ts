import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { SettingsPane } from "../src/settings/settings-pane"

const draw = (pane: "providers" | "vault" | "devices" | "video" | "apps" | "memory"): string =>
  renderToStaticMarkup(
    createElement(SettingsPane, {
      pane,
      client: null,
      onClient: () => undefined,
      onPaneChange: () => undefined,
      onOpenNetwork: undefined,
    }),
  )

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("the settings seen from another device", () => {
  it.each(["providers", "vault", "devices", "video", "apps", "memory"] as const)(
    "says that %s belongs to the computer",
    (pane) => {
      vi.stubGlobal("aivora", { mediaUrl: async () => "" })
      expect(draw(pane)).toContain("solo se puede ver y cambiar en la PC")
    },
  )
})
