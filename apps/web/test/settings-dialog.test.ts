import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ClientsProvider } from "../src/clients/clients-context"
import { Dialog } from "../src/components/ui/dialog"
import { NavRail } from "../src/layout/nav-rail"
import { ViewProvider } from "../src/layout/view-context"
import { SettingsBody } from "../src/settings/settings-dialog"
import {
  CLIENT_SECTIONS,
  type ClientTarget,
  DEFAULT_SETTINGS_PANE,
  filterSettingsNav,
  SETTINGS_NAV,
  type SettingsPaneId,
  settingsPaneTitle,
} from "../src/settings/settings-nav"
import { CLIENTS } from "./clients-fixture"

afterEach(() => vi.unstubAllGlobals())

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

describe("a client inside Ajustes", () => {
  const page = (initialClient: ClientTarget | null, pane: SettingsPaneId = "clients") =>
    renderToStaticMarkup(
      createElement(
        ClientsProvider,
        { initialState: { status: "ready", clients: CLIENTS } },
        createElement(
          Dialog,
          { open: true },
          createElement(SettingsBody, { pane, onPaneChange: () => undefined, initialClient }),
        ),
      ),
    )

  it("lists the clients until one is chosen", () => {
    const html = page(null)
    expect(html).toContain('aria-label="Editar Gota Dulce"')
    expect(html).not.toContain("Configuración del cliente")
  })

  it.each([
    ["general", "Ruta completa de una carpeta que ya exista"],
    ["brand", "Notas de marca"],
    ["accounts", "Cuenta de Instagram (opcional)"],
    ["memory", "Lo que Aivora recuerda"],
    ["browser", "Borrar perfil…"],
  ] as const)("shows only the %s section, with the client in the title", (section, text) => {
    const html = page({ clientId: "gd", section })
    expect(html).toContain('<span class="min-w-0 truncate font-medium">Gota Dulce</span>')
    expect(html).toContain(text)
    expect(html.match(/role="tabpanel"/g)).toHaveLength(1)
    for (const { label } of CLIENT_SECTIONS) expect(html).toContain(label)
    const others = [
      "Ruta completa de una carpeta que ya exista",
      "Notas de marca",
      "Cuenta de Instagram (opcional)",
      "Lo que Aivora recuerda",
      "Borrar perfil…",
    ].filter((other) => other !== text)
    for (const other of others) expect(html).not.toContain(other)
  })

  it("has one scroll area for the page and one for the navigation", () => {
    for (const { id } of CLIENT_SECTIONS) {
      const html = page({ clientId: "gd", section: id })
      expect(html.match(/overflow-y-auto/g)).toHaveLength(2)
      expect(html).not.toContain("max-h-")
    }
  })

  it("goes back to the list when the client does not exist", () => {
    expect(page({ clientId: "zz", section: "memory" })).toContain('aria-label="Editar Gota Dulce"')
  })

  it("says that the browser is only on the computer from another device", () => {
    vi.stubGlobal("aivora", { mediaUrl: async () => "" })
    const html = page({ clientId: "gd", section: "browser" })
    expect(html).toContain("Esto solo se puede ver y cambiar en la PC donde corre Aivora.")
    expect(html).not.toContain("Borrar perfil…")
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
