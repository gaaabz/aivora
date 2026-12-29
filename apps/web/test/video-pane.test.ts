import type { VideoStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { VideoPaneView } from "../src/ajustes/panes/video-pane"
import { jobLabel } from "../src/media/video-progress"
import { askVideo, NO_VIDEO_BRIDGE_MESSAGE, readVideoBridge } from "../src/media/video-status"

const STATUS: VideoStatus = {
  supported: true,
  install: { state: "absent" },
  partial: false,
  downloads: [
    { name: "HyperFrames 0.10.63", source: "registry.npmjs.org", bytes: 35_000_000 },
    { name: "Chrome Headless Shell", source: "storage.googleapis.com", bytes: 129_000_000 },
  ],
  installedBytes: 410_000_000,
  browser: {
    supported: true,
    install: { state: "installed" },
    downloads: [{ name: "Navegador", source: "browser.test", bytes: 133_000_000 }],
    installedBytes: 304_000_000,
  },
  ffmpeg: {
    supported: true,
    install: { state: "installed" },
    downloads: [{ name: "FFmpeg", source: "ffmpeg.test", bytes: 119_000_000 }],
    installedBytes: 233_000_000,
  },
  speech: {
    supported: true,
    install: { state: "installed" },
    downloads: [{ name: "Motor de voz", source: "speech.test", bytes: 200_000_000 }],
    installedBytes: 201_000_000,
  },
  jobs: [],
}

function draw(changes: Partial<VideoStatus>, error?: string): string {
  const status = { ...STATUS, ...changes }
  return renderToStaticMarkup(
    createElement(VideoPaneView, { status, error, onChange: () => undefined }),
  )
}

describe("the video settings", () => {
  it("shows what is downloaded, from where and its size before asking", () => {
    const html = draw({})
    for (const text of [
      "Descarga 164 MB y ocupa 410 MB",
      "HyperFrames, Chrome y FFmpeg",
      "Chrome Headless Shell y tipos de letra",
      "HyperFrames 0.10.63",
      "registry.npmjs.org",
      "129 MB",
      "Descargar e instalar",
    ]) {
      expect(html).toContain(text)
    }
  })

  it("offers the browser for images alone, and one installation at a time", () => {
    const browser = { ...STATUS.browser, install: { state: "absent" } } as const
    const html = draw({ browser })
    expect(html).toContain("Descarga 133 MB y ocupa 304 MB")
    expect(html.match(/Descargar e instalar/g)).toHaveLength(2)
    const busy = draw({ browser, install: { state: "installing", percent: 5 } })
    expect(busy).toMatch(/<button[^>]*disabled[^>]*>Descargar e instalar/)
  })

  it("offers FFmpeg alone for the photos and videos of an iPhone", () => {
    const html = draw({
      install: { state: "installed" },
      ffmpeg: { ...STATUS.ffmpeg, install: { state: "absent" } },
    })
    expect(html).toContain("Edición de vídeo y audio")
    expect(html).not.toContain("Fotos y vídeos de iPhone")
    expect(html).toContain("Descarga 119 MB y ocupa 233 MB")
    expect(html.match(/Descargar e instalar/g)).toHaveLength(1)
  })

  it("offers the subtitles alone and says that the sound stays here", () => {
    const html = draw({
      install: { state: "installed" },
      speech: { ...STATUS.speech, install: { state: "absent" } },
    })
    expect(html).toContain("Descarga 200 MB y ocupa 201 MB")
    expect(html).toContain("el audio nunca se envía a internet")
    expect(html.match(/Descargar e instalar/g)).toHaveLength(1)
  })

  it("shows the progress, the failure and the end", () => {
    const installing = draw({ install: { state: "installing", percent: 30 } })
    expect(installing).toContain("30 %")
    expect(installing).toContain("Cancelar")
    const failed = draw({ install: { state: "failed", message: "Sin conexión." } })
    expect(failed).toContain("Sin conexión.")
    expect(failed).toContain("Reintentar")
    const done = draw({ install: { state: "installed" } })
    expect(done).not.toContain("<button")
  })

  it("shows the FFmpeg licence, author and source code, and only what is missing", () => {
    const html = draw({
      partial: true,
      installedBytes: 233_000_000,
      downloads: [
        {
          name: "FFmpeg y FFprobe 9.1",
          source: "github.com/GyanD/codexffmpeg",
          bytes: 119_000_000,
          legal: { license: "GPLv3", author: "Gyan", sourceCode: "https://source.example.test" },
        },
      ],
    })
    for (const text of [
      "Solo falta lo que aparece en esta lista",
      "Descarga 119 MB y ocupa 233 MB",
      "Autor: Gyan. Licencia: GPLv3",
      'href="https://source.example.test"',
    ]) {
      expect(html).toContain(text)
    }
    expect(html).not.toContain("winget")
  })

  it("offers the rest when one tool does not work in this computer and explains it", () => {
    const missing = { supported: false, install: { state: "absent" }, downloads: [] } as const
    const absent = { install: { state: "absent" } } as const
    const mac = draw({
      browser: { ...STATUS.browser, ...absent },
      ffmpeg: { ...STATUS.ffmpeg, ...absent },
      speech: { ...STATUS.speech, ...missing },
    })
    expect(mac.match(/Descargar e instalar/g)).toHaveLength(3)
    expect(mac.match(/Solo funciona en Windows de 64 bits y macOS 13 o posterior\./g)).toHaveLength(
      1,
    )
  })

  it("explains an unsupported computer", () => {
    const missing = { supported: false }
    const unsupported = draw({
      ...missing,
      browser: { ...STATUS.browser, ...missing },
      ffmpeg: { ...STATUS.ffmpeg, ...missing },
      speech: { ...STATUS.speech, ...missing },
    })
    expect(unsupported).toContain("Windows de 64 bits y macOS 13 o posterior")
    expect(unsupported).not.toContain("<button")
  })
})

describe("the video status", () => {
  it("names each stage", () => {
    const label = (stage: "waiting" | "checking" | "rendering" | "editing" | "listening") =>
      jobLabel({ pieceId: "p", stage, percent: 40 })
    expect(label("waiting")).toBe("En espera de otro vídeo")
    expect(label("checking")).toBe("Comprobando el diseño")
    expect(label("rendering")).toBe("Creando el vídeo: 40 %")
    expect(label("editing")).toBe("Editando el vídeo: 40 %")
    expect(label("listening")).toBe("Escuchando el vídeo: 40 %")
  })

  it("reports a missing or failing bridge", async () => {
    expect(readVideoBridge({})).toBeUndefined()
    expect(await askVideo(undefined)).toEqual({ ok: false, message: NO_VIDEO_BRIDGE_MESSAGE })
    const broken = async () => {
      throw new Error("roto")
    }
    expect(await askVideo({ videoStatus: broken, changeVideoSuite: broken })).toEqual({
      ok: false,
      message: "roto",
    })
  })
})
