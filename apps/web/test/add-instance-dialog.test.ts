import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  AddInstanceForm,
  buildCreateMutation,
  type CreateInstanceInput,
  instanceIdEditError,
  instanceIdSaveError,
  multipleAccountsText,
  nameForDriverChange,
  previewInstanceId,
  submitAddInstance,
} from "../src/settings/panes/add-instance-dialog"

describe("instance id derivation in the add dialog", () => {
  it("derives <driver>_<name> in lowercase with underscores", () => {
    expect(previewInstanceId("claude", "Claude personal", [])).toBe("claude_claude_personal")
    expect(previewInstanceId("codex", "Trabajo!", [])).toBe("codex_trabajo")
  })

  it("falls back to the driver name when the name is empty", () => {
    expect(previewInstanceId("claude", "", [])).toBe("claude_claude_code")
    expect(previewInstanceId("codex", "  ", [])).toBe("codex_codex")
  })

  it("disambiguates collisions with _2, _3 suffixes", () => {
    expect(previewInstanceId("claude", "", ["claude_claude_code"])).toBe("claude_claude_code_2")
    expect(previewInstanceId("claude", "", ["claude_claude_code", "claude_claude_code_2"])).toBe(
      "claude_claude_code_3",
    )
  })
})

describe("instance id validation timing", () => {
  it("reports the format messages while editing", () => {
    expect(instanceIdEditError("")).toBe("El ID de la instancia es obligatorio.")
    expect(instanceIdEditError("a".repeat(65))).toBe("El ID debe tener 64 caracteres o menos.")
    expect(instanceIdEditError("1personal")).toBe(
      "El ID debe empezar con una letra y usar solo letras, números, '-' o '_'.",
    )
    expect(instanceIdEditError("con espacios")).toBe(
      "El ID debe empezar con una letra y usar solo letras, números, '-' o '_'.",
    )
  })

  it("never reports a duplicate before saving", () => {
    expect(instanceIdEditError("claude_personal")).toBeUndefined()
    expect(instanceIdSaveError("claude_personal", ["claude_personal"])).toBe(
      "Ya existe una instancia llamada 'claude_personal'.",
    )
    expect(instanceIdSaveError("claude_personal", ["claude_other"])).toBeUndefined()
  })
})

describe("buildCreateMutation", () => {
  it("sends a create mutation with only the filled fields", () => {
    expect(
      buildCreateMutation({
        driver: "claude",
        name: " Claude personal ",
        accentColor: "#22C55E",
        instanceId: "claude_claude_personal",
        binaryPath: " ",
        homePath: "C:/claude-personal",
        launchArgs: "",
        rows: [
          {
            id: 0,
            name: "CLAUDE_CONFIG_DIR",
            value: "C:/claude-personal",
            sensitive: false,
            configured: false,
          },
          { id: 1, name: "ANTHROPIC_API_KEY", value: "s3cret", sensitive: true, configured: false },
          { id: 2, name: "  ", value: "dropped", sensitive: false, configured: false },
        ],
      }),
    ).toEqual({
      operation: "create",
      instanceId: "claude_claude_personal",
      instance: {
        driver: "claude",
        displayName: "Claude personal",
        accentColor: "#22C55E",
        environment: [
          { name: "CLAUDE_CONFIG_DIR", sensitive: false, value: "C:/claude-personal" },
          { name: "ANTHROPIC_API_KEY", sensitive: true, value: "s3cret" },
        ],
        config: { homePath: "C:/claude-personal" },
      },
    })
  })

  it("omits the default display name, invalid colors and empty config", () => {
    expect(
      buildCreateMutation({
        driver: "codex",
        name: "",
        accentColor: "blue",
        instanceId: "codex_codex",
        binaryPath: "",
        homePath: "",
        launchArgs: "",
        rows: [],
      }),
    ).toEqual({
      operation: "create",
      instanceId: "codex_codex",
      instance: { driver: "codex" },
    })
  })
})

describe("multiple accounts notice", () => {
  it("uses the exact texts per driver", () => {
    expect(multipleAccountsText("claude")).toBe(
      "No recomendamos gestionar varias cuentas de Claude en Aivora. Aivora no incluye un cambiador automático de cuentas para no arriesgar bloqueos por los términos del proveedor; agregar una cuenta separada de trabajo o personal sí está soportado.",
    )
    expect(multipleAccountsText("codex")).toContain("varias cuentas de Codex en Aivora")
  })

  it("appears only when an authenticated instance of the driver already exists", () => {
    const render = (authenticatedDrivers: readonly ("claude" | "codex")[]): string =>
      renderToStaticMarkup(
        createElement(AddInstanceForm, {
          takenIds: ["claude", "codex"],
          authenticatedDrivers,
          onCreate: async () => undefined,
          onClose: () => undefined,
        }),
      )
    const withAccount = render(["claude"])
    expect(withAccount).toContain('data-slot-name="multiple-accounts-note"')
    expect(withAccount).toContain(multipleAccountsText("claude"))
    const without = render([])
    expect(without).not.toContain("multiple-accounts-note")
    const codexOnly = render(["codex"])
    expect(codexOnly).not.toContain("multiple-accounts-note")
  })

  it("defaults the name to the driver and follows driver changes until edited", () => {
    expect(nameForDriverChange({ name: "Claude Code", edited: false, nextDriver: "codex" })).toBe(
      "Codex",
    )
    expect(nameForDriverChange({ name: "Claude Code", edited: false, nextDriver: "claude" })).toBe(
      "Claude Code",
    )
    expect(nameForDriverChange({ name: "Personal", edited: true, nextDriver: "codex" })).toBe(
      "Personal",
    )
    const html = renderToStaticMarkup(
      createElement(AddInstanceForm, {
        takenIds: ["claude", "codex"],
        authenticatedDrivers: [],
        onCreate: async () => undefined,
        onClose: () => undefined,
      }),
    )
    expect(html).toContain('value="Claude Code"')
  })

  it("renders the one-step form with the derived id preview", () => {
    const html = renderToStaticMarkup(
      createElement(AddInstanceForm, {
        takenIds: ["claude", "codex"],
        authenticatedDrivers: [],
        onCreate: async () => undefined,
        onClose: () => undefined,
      }),
    )
    expect(html).toContain("Proveedor")
    expect(html).toContain("Nombre")
    expect(html).toContain("claude_claude_code")
    expect(html).toContain("Avanzado")
    expect(html).toContain("Guardar")
    expect(html).toContain("Cancelar")
  })
})

describe("submitAddInstance", () => {
  const VALUES: CreateInstanceInput = {
    driver: "claude",
    name: "Claude personal",
    accentColor: "#22C55E",
    instanceId: "claude_personal",
    binaryPath: "",
    homePath: "C:/claude-personal",
    launchArgs: "",
    rows: [],
  }

  it("closes only when the server accepts the create", async () => {
    const sent: unknown[] = []
    const outcome = await submitAddInstance(VALUES, ["claude", "codex"], async (mutation) => {
      sent.push(mutation)
      return undefined
    })
    expect(outcome).toEqual({ closed: true })
    expect(sent).toEqual([buildCreateMutation(VALUES)])
  })

  it("stays open with the typed values intact when the server refuses", async () => {
    const before = structuredClone(VALUES)
    const outcome = await submitAddInstance(VALUES, ["claude", "codex"], async () => {
      return "the provider instance already exists"
    })
    expect(outcome).toEqual({ closed: false, error: "the provider instance already exists" })
    expect(VALUES).toEqual(before)
  })

  it("stays open when the create throws instead of answering", async () => {
    const outcome = await submitAddInstance(VALUES, ["claude", "codex"], async () => {
      throw new Error("backend unreachable")
    })
    expect(outcome).toEqual({ closed: false, error: "backend unreachable" })
  })

  it("reports a duplicate id on save without calling the server", async () => {
    let calls = 0
    const outcome = await submitAddInstance(VALUES, ["claude_personal"], async () => {
      calls += 1
      return undefined
    })
    expect(outcome).toEqual({
      closed: false,
      error: "Ya existe una instancia llamada 'claude_personal'.",
    })
    expect(calls).toBe(0)
  })
})
