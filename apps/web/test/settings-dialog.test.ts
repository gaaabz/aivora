import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Dialog } from "../src/components/ui/dialog"
import { NavRail } from "../src/layout/nav-rail"
import { ViewProvider } from "../src/layout/view-context"
import { SettingsBody } from "../src/settings/settings-dialog"
import {
  DEFAULT_SETTINGS_PANE,
  filterSettingsNav,
  SETTINGS_NAV,
  type SettingsPaneId,
  settingsPaneTitle,
} from "../src/settings/settings-nav"

function render(pane: SettingsPaneId, initialQuery = ""): string {
  return renderToStaticMarkup(
    createElement(
      Dialog,
      { open: true },
      createElement(SettingsBody, { pane, onPaneChange: () => undefined, initialQuery }),
    ),
  )
}

function navLabels(query: string): string[] {
  return filterSettingsNav(query).flatMap((group) => group.items.map((item) => item.label))
}

describe("settings navigation", () => {
  it("lists every group and pane of the design in order", () => {
    expect(
      SETTINGS_NAV.map((group) => [group.label, group.items.map((item) => item.label)]),
    ).toEqual([
      ["Aplicación", ["General", "Apariencia", "Notificaciones", "Teclado", "Voz", "Dispositivos"]],
      ["Agentes", ["Proveedores", "Memoria", "Habilidades", "Rutinas"]],
      ["Espacio", ["Clientes", "Integraciones", "Archivadas", "Claves", "Vídeo e imágenes"]],
    ])
  })

  it("opens on General", () => {
    expect(DEFAULT_SETTINGS_PANE).toBe("general")
    expect(settingsPaneTitle(DEFAULT_SETTINGS_PANE)).toBe("General")
  })

  it("filters panes case-insensitively, trimming the query, and drops empty groups", () => {
    expect(filterSettingsNav("  PRO ").map((group) => group.label)).toEqual(["Agentes"])
    expect(navLabels("  PRO ")).toEqual(["Proveedores"])
  })

  it("keeps panes from several groups when they match", () => {
    expect(navLabels("cl")).toEqual(["Teclado", "Clientes", "Claves"])
  })

  it("returns every group for an empty query and none when nothing matches", () => {
    expect(filterSettingsNav("")).toBe(SETTINGS_NAV)
    expect(filterSettingsNav("zzz")).toEqual([])
  })
})

describe("SettingsBody", () => {
  it("renders the search, the groups and the title of the active pane", () => {
    const html = render("providers")
    expect(html).toContain('placeholder="Buscar ajustes"')
    for (const group of ["Aplicación", "Agentes", "Espacio"]) {
      expect(html).toContain(group)
    }
    expect(html).toContain('<span class="font-medium">Proveedores</span>')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('aria-label="Cerrar"')
  })

  it("filters the navigation with the search query", () => {
    const html = render("general", "tecla")
    expect(html).toContain(">Teclado</button>")
    expect(html).not.toContain(">Apariencia</button>")
    expect(html).not.toContain("Agentes")
  })

  it.each([
    ["notif", "Avisos de conversaciones"],
    ["keys", "Enviar mensaje"],
  ] as const)("fills the %s pane", (pane, text) => {
    expect(render(pane)).toContain(text)
  })
})

describe("NavRail settings button", () => {
  it("is the trigger of the settings dialog", () => {
    const html = renderToStaticMarkup(createElement(ViewProvider, null, createElement(NavRail)))
    expect(html).toMatch(
      /aria-label="Ajustes"[^>]*aria-haspopup="dialog"|aria-haspopup="dialog"[^>]*aria-label="Ajustes"/,
    )
  })
})
