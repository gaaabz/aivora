import type { InstallablePart, VideoStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  AGENT_GOES_ON,
  InstallRequestView,
  type InstallRequestViewProps,
  VIDEO_PLUGIN_NOTE,
} from "../src/chat/install-request"

const PART: InstallablePart = {
  supported: true,
  install: { state: "absent" },
  downloads: [{ name: "Navegador", source: "browser.test", bytes: 133_000_000 }],
  installedBytes: 304_000_000,
}
const STATUS: VideoStatus = {
  ...PART,
  partial: false,
  browser: PART,
  ffmpeg: PART,
  speech: PART,
  jobs: [],
}

function draw(
  changes: Partial<VideoStatus> = {},
  part: InstallRequestViewProps["part"] = "browser",
): string {
  return renderToStaticMarkup(
    createElement(InstallRequestView, {
      part,
      after: AGENT_GOES_ON,
      status: { ...STATUS, ...changes },
      busy: false,
      error: null,
      onInstall: () => undefined,
      onDismiss: () => undefined,
    }),
  )
}

describe("the installation in the chat", () => {
  it("says what it is, its sizes and where it comes from before it asks", () => {
    const html = draw()
    for (const text of [
      "Imágenes diseñadas",
      "Crea ofertas",
      "Ver detalles",
      "Descarga 133 MB y ocupa 304 MB",
      "Desde browser.test",
      ">Instalar<",
      ">Ahora no<",
    ]) {
      expect(html).toContain(text)
    }
  })

  it("explains that the plugin of the agent does not make the video", () => {
    expect(draw({}, "video")).toContain(VIDEO_PLUGIN_NOTE)
    expect(draw()).not.toContain(VIDEO_PLUGIN_NOTE)
    expect(draw({ install: { state: "installed" } }, "video")).not.toContain(VIDEO_PLUGIN_NOTE)
  })

  it("shows the progress, also of an installation that began in the settings", () => {
    const installing = { ...PART, install: { state: "installing", percent: 42 } } as const
    expect(draw({ browser: installing })).toContain("42 %")
    const other = draw({ speech: installing })
    expect(other).toContain("Instalando Subtítulos")
    expect(other).not.toContain(">Instalar<")
  })

  it("explains a failure and offers to try again", () => {
    const html = draw({
      browser: { ...PART, install: { state: "failed", message: "Sin conexión." } },
    })
    expect(html).toContain("Sin conexión.")
    expect(html).toContain(">Reintentar<")
  })

  it("offers nothing more once it is installed", () => {
    const html = draw({ browser: { ...PART, install: { state: "installed" } } })
    expect(html).toContain("instalado")
    expect(html).not.toContain(">Instalar<")
  })
})
