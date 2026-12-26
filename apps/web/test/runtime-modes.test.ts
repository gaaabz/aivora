import { describe, expect, it } from "vitest"

import {
  DEFAULT_RUNTIME_MODE,
  RUNTIME_MODES,
  resolveRuntimeMode,
  runtimeModeChoices,
} from "../src/chat/runtime-modes"

describe("runtime modes", () => {
  it("names the four modes with the issue's descriptions, in order", () => {
    expect(RUNTIME_MODES.map((mode) => [mode.mode, mode.label, mode.description])).toEqual([
      ["approval-required", "Supervisado", "Pregunta antes de comandos y cambios de archivos."],
      [
        "auto-accept-edits",
        "Aceptar ediciones",
        "Aprueba las ediciones solo y pregunta antes de otras acciones.",
      ],
      [
        "auto",
        "Automático",
        "Los proveedores compatibles aprueban las acciones rutinarias; los demás siguen preguntando.",
      ],
      ["full-access", "Acceso completo", "Permite comandos y ediciones sin preguntar."],
    ])
  })

  it("defaults a new thread to full access", () => {
    expect(DEFAULT_RUNTIME_MODE).toBe("full-access")
  })

  it("disables the modes a provider does not support, with the reason", () => {
    const choices = runtimeModeChoices(["approval-required"], "Claude")
    expect(choices.map((choice) => [choice.mode, choice.disabled])).toEqual([
      ["approval-required", false],
      ["auto-accept-edits", true],
      ["auto", true],
      ["full-access", true],
    ])
    expect(choices[1]?.reason).toBe("Claude no admite este modo")
    expect(choices[0]?.reason).toBeUndefined()
  })

  it("offers every mode when the provider list is empty", () => {
    expect(runtimeModeChoices([], "Codex").every((choice) => !choice.disabled)).toBe(true)
  })

  it("keeps a supported mode and falls back to the first supported one otherwise", () => {
    expect(resolveRuntimeMode("full-access", [])).toBe("full-access")
    expect(resolveRuntimeMode("auto", ["auto", "full-access"])).toBe("auto")
    expect(resolveRuntimeMode("full-access", ["auto-accept-edits", "approval-required"])).toBe(
      "approval-required",
    )
  })
})
