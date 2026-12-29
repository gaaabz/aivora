import type { BrowserProfileStatus } from "@aivora/contracts"
import { META_ORIGINS, TIKTOK_ORIGINS } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Dialog } from "../src/components/ui/dialog"
import { installText, NETWORKS, NetworkRows } from "../src/settings/panes/apps-pane"

function rows(profile: BrowserProfileStatus | undefined, publishing = false): string {
  return renderToStaticMarkup(
    createElement(
      Dialog,
      { open: true },
      createElement(NetworkRows, {
        profile,
        busy: false,
        publishing,
        onRun: () => undefined,
        onOpen: () => undefined,
      }),
    ),
  )
}

describe("integrations", () => {
  it("only opens addresses that the client browser allows", () => {
    for (const { url } of NETWORKS) {
      expect([...META_ORIGINS, ...TIKTOK_ORIGINS]).toContain(new URL(url).origin)
    }
  })

  it("offers to open only the networks allowed for the client and never says connected", () => {
    const html = rows({ metaEnabled: true, tiktokEnabled: false, restartNeeded: false })
    expect(html).toContain('aria-label="Abrir Instagram"')
    expect(html).toContain('aria-label="Abrir Facebook"')
    expect(html).toContain('aria-label="Permitir TikTok"')
    expect(html).not.toMatch(/conectad/i)
  })

  it("does not open a network while a publication uses the browser", () => {
    const html = rows({ metaEnabled: true, tiktokEnabled: true, restartNeeded: false }, true)
    expect(html.match(/disabled=""/g)).toHaveLength(3)
  })

  it("tells the real state of a tool", () => {
    const part = { supported: true, downloads: [], installedBytes: 0 }
    expect(installText({ ...part, install: { state: "absent" } })).toBe("Sin instalar")
    expect(installText({ ...part, install: { state: "installing", percent: 40 } })).toBe(
      "Instalando, 40 %",
    )
  })
})
