import type { ProviderSettings, ProviderStatus } from "@aivora/contracts"
import { createElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ENV_HELP_TEXT, HOME_DIR_HELP_TEXT } from "../src/settings/panes/add-instance-dialog"
import { ProviderAccentColorPicker } from "../src/settings/panes/provider-accent-color-picker"
import {
  deleteConfirmText,
  environmentFromRows,
  instanceConfigOf,
  instanceViews,
  instanceWithAccentColor,
  instanceWithDisplayName,
  instanceWithText,
  nameCommitNeeded,
  ProvidersView,
  type ProvidersViewProps,
  type ProviderVariable,
  resetConfirmText,
  rowsFromEntry,
  VariableRow,
} from "../src/settings/panes/providers-pane"
import {
  filterModels,
  modelCountLabel,
  modelRows,
  providerSummary,
  statusTone,
  verifiedAgo,
} from "../src/settings/provider-status-model"

const NOW = Date.parse("2026-01-01T00:06:00.000Z")

function status(overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    instanceId: overrides.instanceId ?? overrides.id ?? "claude",
    continuationKey:
      overrides.continuationKey ??
      `${overrides.id ?? "claude"}:instance:${overrides.instanceId ?? overrides.id ?? "claude"}`,
    id: "claude",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "2.1.300",
    status: "ready",
    auth: "authenticated",
    models: [{ slug: "opus", name: "Claude Opus", optionDescriptors: [] }],
    supportedRuntimeModes: [],
    reportsContextWindow: true,
    checkedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }
}

const SETTINGS: ProviderSettings = {
  version: 1,
  providers: {
    claude: {
      binaryPath: "/usr/bin/claude",
      customModels: [{ slug: "my-model", name: "Mi modelo" }],
      environment: [
        { name: "ANTHROPIC_API_KEY", sensitive: true, configured: true },
        { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://proxy.local" },
      ],
    },
  },
}

const PERSONAL = status({
  instanceId: "claude_personal",
  continuationKey: "claude:home:C:/personal",
  displayName: "Claude Personal",
  accentColor: "#22C55E",
})

function props(overrides: Partial<ProvidersViewProps> = {}): ProvidersViewProps {
  const noop = (): void => undefined
  return {
    settings: SETTINGS,
    error: undefined,
    loading: false,
    now: NOW,
    instances: instanceViews([status()], SETTINGS),
    selectedInstanceId: "claude",
    nameValue: "Claude",
    fields: { binaryPath: "/usr/bin/claude", homePath: "", launchArgs: "" },
    rows: rowsFromEntry(SETTINGS.providers.claude?.environment),
    query: "",
    pendingRemoval: null,
    onSelect: noop,
    onEnabledChange: noop,
    onNameChange: noop,
    onNameCommit: noop,
    onAccentColorChange: noop,
    onFieldChange: noop,
    onFieldCommit: noop,
    onRowsChange: noop,
    onRowsCommit: noop,
    onQueryChange: noop,
    onAddModel: async () => true,
    onRemoveModel: noop,
    onRefresh: noop,
    onRequestRemoval: noop,
    onCancelRemoval: noop,
    onConfirmRemoval: noop,
    onAddInstance: noop,
    ...overrides,
  }
}

function withInstances(
  statuses: readonly ProviderStatus[],
  settings: ProviderSettings | undefined = SETTINGS,
): Partial<ProvidersViewProps> {
  return { instances: instanceViews(statuses, settings), settings }
}

function render(overrides: Partial<ProvidersViewProps> = {}): string {
  return renderToStaticMarkup(createElement(ProvidersView, props(overrides)))
}

function elementsOf(node: ReactNode, found: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, found)
  } else if (typeof node === "object" && node !== null && "props" in node) {
    const element = node as ReactElement<{ children?: ReactNode }>
    found.push(element)
    elementsOf(element.props.children, found)
  }
  return found
}

function findByLabel(overrides: Partial<ProvidersViewProps>, label: string): ReactElement {
  const tree = ProvidersView(props(overrides))
  const match = elementsOf(tree).find(
    (element) => (element.props as { "aria-label"?: string })["aria-label"] === label,
  )
  if (match === undefined) throw new Error(`no element labelled ${label}`)
  return match
}

describe("ProvidersView real status", () => {
  it("shows the dot, summary, version and verification age of the provider", () => {
    const html = render()
    expect(html).toContain('data-tone="ready"')
    expect(html).toContain("Autenticado")
    expect(html).toContain("v2.1.300")
    expect(html).toContain("Verificado hace 6 min")
    expect(html).toContain("Actualizar estado")
  })

  it("lists the providers still without data as checking", () => {
    const html = render(withInstances([]))
    expect(html).toContain("Comprobando el estado del proveedor")
    expect(html).toContain('data-tone="neutral"')
    expect(html).not.toContain("Verificado hace")
  })

  it("shows the unavailable summary with the server message", () => {
    const html = render(withInstances([status({ status: "error", message: "se cayó el proceso" })]))
    expect(html).toContain("No disponible")
    expect(html).toContain("se cayó el proceso")
    expect(html).toContain('data-tone="error"')
  })

  it("loads no assets from a CDN", () => {
    expect(render()).not.toMatch(/(src|href)="https?:/)
  })
})

describe("ProvidersView fields", () => {
  it("renders the three fields with the binary placeholder", () => {
    const html = render({ fields: { binaryPath: "", homePath: "", launchArgs: "" } })
    expect(html).toContain("Ruta del binario")
    expect(html).toContain('placeholder="claude"')
    expect(html).toContain("Directorio de configuración")
    expect(html).toContain(HOME_DIR_HELP_TEXT)
    expect(html).toContain("Argumentos de lanzamiento")
  })

  it("commits a field with the value typed when it loses focus", () => {
    const commits: unknown[] = []
    const input = findByLabel(
      { onFieldCommit: (field, value) => commits.push([field, value]) },
      "Ruta del binario",
    )
    const onBlur = (input.props as { onBlur: (event: unknown) => void }).onBlur
    onBlur({ currentTarget: { value: "/opt/claude" } })
    expect(commits).toEqual([["binaryPath", "/opt/claude"]])
  })

  it("keeps showing what was typed while an error is displayed", () => {
    const html = render({
      error: "settings.providers.claude.binaryPath must be a string",
      fields: { binaryPath: "typed-path", homePath: "", launchArgs: "" },
    })
    expect(html).toContain("settings.providers.claude.binaryPath must be a string")
    expect(html).toContain('value="typed-path"')
    expect(html).toContain('role="alert"')
  })

  it("calls refresh from the Actualizar estado button", () => {
    const refreshed: string[] = []
    const button = elementsOf(
      ProvidersView(props({ onRefresh: (instanceId) => refreshed.push(instanceId) })),
    ).find(
      (element) =>
        element.type === "button" && JSON.stringify(element.props).includes("Actualizar"),
    )
    if (button === undefined) throw new Error("no refresh button")
    ;(button.props as { onClick: () => void }).onClick()
    expect(refreshed).toEqual(["claude"])
  })
})

describe("ProvidersView environment", () => {
  it("marks sensitive variables and never renders a value for them", () => {
    const html = render()
    expect(html).toContain("ANTHROPIC_API_KEY")
    expect(html).toContain("Sensible")
    expect(html).toContain("Configurada (valor oculto)")
    expect(html).toMatch(/<input[^>]*type="password"[^>]*aria-label="Valor de la variable"/)
    expect(html).toContain("Texto plano")
    expect(html).toContain("https://proxy.local")
  })

  it("builds the environment sending a sensitive value only when one was typed", () => {
    const rows: ProviderVariable[] = [
      { id: 0, name: "KEPT", value: "", sensitive: true, configured: true },
      { id: 1, name: "NEW", value: "s3cret", sensitive: true, configured: false },
      { id: 2, name: "PLAIN", value: "x", sensitive: false, configured: false },
      { id: 3, name: "  ", value: "dropped", sensitive: false, configured: false },
    ]
    expect(environmentFromRows(rows)).toEqual([
      { name: "KEPT", sensitive: true },
      { name: "NEW", sensitive: true, value: "s3cret" },
      { name: "PLAIN", sensitive: false, value: "x" },
    ])
  })

  it("never turns a stored sensitive entry into a visible value", () => {
    const rows = rowsFromEntry([{ name: "TOKEN", sensitive: true, configured: true }])
    expect(rows).toEqual([{ id: 0, name: "TOKEN", value: "", sensitive: true, configured: true }])
  })
})

describe("VariableRow", () => {
  it("masks a sensitive value and exposes the remove button", () => {
    const html = renderToStaticMarkup(
      createElement(VariableRow, {
        variable: { id: 1, name: "OPENAI_API_KEY", value: "", sensitive: true, configured: false },
        onChange: () => undefined,
        onCommit: () => undefined,
        onRemove: () => undefined,
      }),
    )
    expect(html).toMatch(/<input[^>]*type="password"[^>]*aria-label="Valor de la variable"/)
    expect(html).toContain('aria-label="Quitar variable"')
  })
})

describe("ProvidersView models", () => {
  it("lists built-in and custom models with their count", () => {
    const html = render()
    expect(html).toContain("Claude Opus")
    expect(html).toContain("Mi modelo")
    expect(html).toContain("personalizado")
    expect(html).toContain("2 modelos")
    expect(html).toContain("Añadir modelo personalizado")
    expect(html).not.toContain("Desactivar todos")
    expect(html).not.toMatch(/<button[^>]*role="switch"[^>]*aria-label="Claude Opus"/)
    expect(html).toContain('placeholder="Filtrar modelos"')
  })

  it("filters models by name or slug and pluralizes the count", () => {
    const rows = modelRows(status(), [{ slug: "my-model", name: "Mi modelo" }])
    expect(filterModels(rows, "OPUS").map((row) => row.slug)).toEqual(["opus"])
    expect(filterModels(rows, "my-").map((row) => row.slug)).toEqual(["my-model"])
    expect(filterModels(rows, "zzz")).toEqual([])
    expect(modelCountLabel(1)).toBe("1 modelo")
    expect(modelCountLabel(2)).toBe("2 modelos")
  })
})

describe("status model", () => {
  it("follows the summary order of the spec", () => {
    expect(providerSummary(undefined, true).title).toBe("Comprobando el estado del proveedor")
    expect(providerSummary(status(), false).title).toBe("Desactivado")
    expect(providerSummary(status({ installed: false }), true)).toEqual({
      title: "No encontrado",
      detail: "CLI no detectada en el PATH.",
    })
    expect(providerSummary(status({ auth: "unauthenticated" }), true).title).toBe("No autenticado")
    expect(providerSummary(status({ status: "warning" }), true).title).toBe("Requiere atención")
    expect(providerSummary(status({ status: "error" }), true).title).toBe("No disponible")
    expect(providerSummary(status(), true).title).toBe("Autenticado")
    expect(providerSummary(status({ auth: "unknown" }), true).title).toBe("Disponible")
  })

  it("maps the status to the dot tone", () => {
    expect(statusTone(undefined, true)).toBe("neutral")
    expect(statusTone(status(), false)).toBe("disabled")
    expect(statusTone(status({ status: "warning" }), true)).toBe("warning")
    expect(statusTone(status({ status: "error" }), true)).toBe("error")
    expect(statusTone(status(), true)).toBe("ready")
  })

  it("computes the verification age from checkedAt", () => {
    const at = (offsetMs: number): string | undefined =>
      verifiedAgo("2026-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:00:00.000Z") + offsetMs)
    expect(at(6 * 60_000)).toBe("Verificado hace 6 min")
    expect(at(10_000)).toBe("Verificado hace menos de 1 min")
    expect(at(3 * 3_600_000)).toBe("Verificado hace 3 h")
    expect(at(2 * 86_400_000)).toBe("Verificado hace 2 d")
    expect(verifiedAgo("not a date", NOW)).toBeUndefined()
    expect(verifiedAgo(undefined, NOW)).toBeUndefined()
  })
})

describe("ProvidersView instances", () => {
  it("lists one card per instance with the default first, its name, color and switch", () => {
    const views = instanceViews([PERSONAL, status()], SETTINGS)
    expect(
      views.filter((view) => view.driverId === "claude").map((view) => view.instanceId),
    ).toEqual(["claude", "claude_personal"])
    const html = render({
      instances: views,
      selectedInstanceId: "claude_personal",
      nameValue: "Claude Personal",
    })
    expect(html).toContain('data-instance-id="claude_personal"')
    expect(html).toContain("Claude Personal")
    expect(html).toContain('data-slot-name="instance-avatar"')
    expect(html).toMatch(/aria-label="Nombre"/)
    expect(html).toContain("Agregar instancia")
  })

  it("shows Eliminar instancia only on non-default instances and Restablecer only on defaults", () => {
    const views = instanceViews([status(), PERSONAL], SETTINGS)
    const personal = render({
      instances: views,
      selectedInstanceId: "claude_personal",
      nameValue: "Claude Personal",
    })
    expect(personal).toContain("Eliminar instancia")
    expect(personal).not.toContain(">Restablecer<")
    const home = render({ instances: views })
    expect(home).toContain(">Restablecer<")
    expect(home).not.toContain("Eliminar instancia")
  })

  it("asks with the exact confirmation texts before removing or resetting", () => {
    const views = instanceViews([status(), PERSONAL], SETTINGS)
    const removing = render({
      instances: views,
      selectedInstanceId: "claude_personal",
      nameValue: "Claude Personal",
      pendingRemoval: { instanceId: "claude_personal", action: "delete" },
    })
    expect(removing).toContain(deleteConfirmText("Claude Personal"))
    expect(removing).toContain("¿Eliminar la instancia Claude Personal?")
    const resetting = render({
      instances: views,
      pendingRemoval: { instanceId: "claude", action: "reset" },
    })
    expect(resetting).toContain(resetConfirmText("Claude"))
    expect(resetting).toContain("¿Restablecer Claude a sus valores predeterminados?")
  })

  it("shows the exact help texts under the home directory and the environment variables", () => {
    const html = render()
    expect(html).toContain(HOME_DIR_HELP_TEXT)
    expect(html).toContain(ENV_HELP_TEXT)
    expect(html).toContain("Variables de entorno")
  })

  it("derives views for settings-only instances without status", () => {
    const settings: ProviderSettings = {
      ...SETTINGS,
      instances: {
        claude_personal: { driver: "claude", displayName: "Claude Personal" },
      },
    }
    const views = instanceViews([], settings)
    expect(views.find((view) => view.instanceId === "claude_personal")).toMatchObject({
      displayName: "Claude Personal",
      isDefault: false,
    })
  })
})

describe("instance config builders", () => {
  it("reads the legacy entry for default instances and the explicit instance otherwise", () => {
    expect(instanceConfigOf(SETTINGS, "claude", "claude").config?.binaryPath).toBe(
      "/usr/bin/claude",
    )
    const settings: ProviderSettings = {
      ...SETTINGS,
      instances: { claude_personal: { driver: "claude", accentColor: "#22C55E" } },
    }
    expect(instanceConfigOf(settings, "claude_personal", "claude").accentColor).toBe("#22C55E")
  })

  it("remounts the color picker per instance so a draft never leaks across instances", () => {
    const colored = status({ accentColor: "#22C55E" })
    const plain = status({
      instanceId: "claude_personal",
      continuationKey: "claude:home:C:/personal",
      displayName: "Claude Personal",
    })
    const instances = instanceViews([colored, plain], SETTINGS)
    const pickerOf = (selectedInstanceId: string): ReactElement => {
      const tree = ProvidersView(
        props({ instances, selectedInstanceId, nameValue: selectedInstanceId }),
      )
      const picker = elementsOf(tree).find((element) => element.type === ProviderAccentColorPicker)
      if (picker === undefined) throw new Error("color picker missing")
      return picker
    }
    const inA = pickerOf("claude")
    expect(inA.key).toBe("claude")
    expect((inA.props as { value?: string }).value).toBe("#22C55E")
    const inB = pickerOf("claude_personal")
    expect(inB.key).toBe("claude_personal")
    expect((inB.props as { value?: string }).value).toBeUndefined()
    const changes: (string | undefined)[] = []
    const htmlB = renderToStaticMarkup(
      createElement(ProviderAccentColorPicker, {
        value: undefined,
        onChange: (color) => changes.push(color),
      }),
    )
    expect(htmlB).not.toContain('value="#22C55E"')
    expect(changes).toEqual([])
  })

  it("skips the name upsert when the typed name matches the confirmed one", () => {
    expect(nameCommitNeeded("Claude Personal", "Claude Personal")).toBe(false)
    expect(nameCommitNeeded("  Claude Personal  ", "Claude Personal")).toBe(false)
    expect(nameCommitNeeded("Claude Trabajo", "Claude Personal")).toBe(true)
    expect(nameCommitNeeded("", "Claude Personal")).toBe(true)
  })

  it("clears display name, text fields and invalid colors instead of storing them", () => {
    const base = {
      driver: "claude" as const,
      displayName: "Claude Personal",
      accentColor: "#22C55E",
      config: { binaryPath: "/opt/claude" },
    }
    expect(instanceWithDisplayName(base, "  ")).not.toHaveProperty("displayName")
    expect(instanceWithDisplayName(base, " Trabajo ")).toMatchObject({ displayName: "Trabajo" })
    expect(instanceWithText(base, "binaryPath", "")).not.toHaveProperty("config")
    expect(instanceWithAccentColor(base, "red")).not.toHaveProperty("accentColor")
    expect(instanceWithAccentColor(base, undefined)).not.toHaveProperty("accentColor")
  })
})
