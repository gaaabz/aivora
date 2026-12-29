import type { AppUpdateState } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  nextUpdateAction,
  readUpdateBridge,
  showsUpdateButton,
  updateButtonLabel,
  updateCardTitle,
  updateLabel,
  updateTooltip,
  versionDescription,
} from "../src/updates/update-model"
import { UpdateNotes } from "../src/updates/update-notes"

function state(change: Partial<AppUpdateState>): AppUpdateState {
  return {
    status: "idle",
    currentVersion: "1.0.0",
    version: null,
    releasedAt: null,
    notes: { items: [], totalItems: 0 },
    downloadPercent: null,
    message: null,
    opensDownloadPage: false,
    ...change,
  }
}

const available = state({ status: "available", version: "1.1.0" })
const failed = state({ ...available, message: "Sin conexión." })
const downloading = state({ ...available, status: "downloading", downloadPercent: 42.9 })
const downloaded = state({ ...available, status: "downloaded" })

describe("the update button", () => {
  it("is shown only when there is something to say", () => {
    for (const status of ["idle", "up-to-date", "disabled"] as const) {
      expect(showsUpdateButton(state({ status }))).toBe(false)
    }
    for (const status of ["checking", "error"] as const) {
      expect(showsUpdateButton(state({ status }))).toBe(true)
    }
    for (const shown of [available, downloading, downloaded]) {
      expect(showsUpdateButton(shown)).toBe(true)
    }
  })

  it("does one step per click", () => {
    expect(nextUpdateAction(state({}))).toBe("check")
    expect(nextUpdateAction(state({ status: "up-to-date" }))).toBe("check")
    expect(nextUpdateAction(state({ status: "error" }))).toBe("check")
    expect(nextUpdateAction(available)).toBe("download")
    expect(nextUpdateAction(downloaded)).toBe("install")
    for (const waiting of [downloading, state({ status: "checking" })]) {
      expect(nextUpdateAction(waiting)).toBeNull()
    }
    expect(nextUpdateAction(state({ status: "disabled" }))).toBeNull()
  })

  it("says what happens in each state", () => {
    expect(updateTooltip(available)).toBe("Actualización 1.1.0 lista para descargar")
    expect(updateTooltip(failed)).toBe("La descarga de 1.1.0 falló. Pulsa para reintentar.")
    expect(updateTooltip(downloading)).toBe("Descargando la actualización (42%)")
    expect(updateTooltip(downloaded)).toBe(
      "Actualización 1.1.0 descargada. Pulsa para reiniciar e instalar.",
    )
    expect(updateCardTitle(available)).toBe("Actualización lista para descargar")
    expect(updateCardTitle(failed)).toBe(updateTooltip(failed))
    expect(updateCardTitle(downloaded)).toBe("Actualización lista para instalar")
    expect(updateLabel(failed)).toBe(`${updateTooltip(failed)} Sin conexión.`)
    expect(updateLabel(state({ status: "error", message: "Sin conexión." }))).toBe(
      "Buscar actualizaciones: Sin conexión.",
    )
    expect(updateButtonLabel(available)).toBe("Descargar")
    expect(updateButtonLabel(downloaded)).toBe("Instalar")
    expect(updateButtonLabel(state({ status: "up-to-date" }))).toBe("Al día")
    expect(updateButtonLabel(state({}))).toBe("Buscar actualizaciones")
    expect(versionDescription(state({ status: "disabled", message: "En desarrollo." }))).toBe(
      "En desarrollo.",
    )
    expect(versionDescription(downloaded)).toBe("Actualización disponible.")
  })

  it("offers the download page where the app cannot install the update", () => {
    const page = state({ ...available, opensDownloadPage: true })
    expect(nextUpdateAction(page)).toBe("download")
    expect(updateTooltip(page)).toBe(
      "Versión 1.1.0 disponible. Pulsa para abrir la página de descarga.",
    )
    expect(updateCardTitle(page)).toBe("Versión nueva disponible")
    expect(updateButtonLabel(page)).toBe("Abrir la descarga")
  })

  it("draws the notes as text, with the address of the official release", () => {
    const html = renderToStaticMarkup(
      createElement(UpdateNotes, {
        state: state({
          ...available,
          notes: { items: ["<img src=x onerror=alert(1)>", "Otra"], totalItems: 5 },
        }),
      }),
    )
    expect(html).toContain("&lt;img src=x")
    expect(html).not.toContain("<img")
    expect(html).toContain("/releases/tag/v1.1.0")
    expect(html).toContain("3 cambios más en GitHub")
  })

  it("needs the desktop app", () => {
    expect(readUpdateBridge(undefined)).toBeUndefined()
    expect(readUpdateBridge({})).toBeUndefined()
    expect(readUpdateBridge({ appUpdate: () => {} })).toBeDefined()
  })
})
