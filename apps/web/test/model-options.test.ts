import type { ProviderModel } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import {
  effortLevel,
  keptOptions,
  modelControls,
  optionLabel,
  sendableOptions,
  triggerParts,
} from "../src/chat/model-options"

const EFFORT_CHOICES = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", isDefault: true },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "max", label: "Max" },
  { id: "ultrathink", label: "Ultrathink" },
]

const OPUS: ProviderModel = {
  slug: "claude-opus-5-5",
  name: "Claude Opus 5.5",
  optionDescriptors: [
    {
      type: "select",
      id: "effort",
      label: "Reasoning",
      options: EFFORT_CHOICES,
      promptInjectedValues: ["ultrathink"],
    },
    { type: "boolean", id: "ultracode", label: "Ultracode" },
    { type: "boolean", id: "fastMode", label: "Fast Mode" },
  ],
}

const SOL: ProviderModel = { slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", optionDescriptors: [] }

describe("option labels", () => {
  it("words the known ids in Spanish and humanizes the rest", () => {
    expect(optionLabel("effort")).toBe("Esfuerzo")
    expect(optionLabel("reasoningEffort")).toBe("Esfuerzo")
    expect(optionLabel("fastMode")).toBe("Modo rápido")
    expect(optionLabel("serviceTier")).toBe("Nivel de servicio")
    expect(optionLabel("contextWindow")).toBe("Ventana de contexto")
    expect(optionLabel("thinking_budget")).toBe("Thinking budget")
  })
})

describe("modelControls", () => {
  it("draws five effort levels with Medio marked Predeterminado, and Ultracode and fast mode as switches", () => {
    const [effort, ultracode, fast] = modelControls(OPUS, [])
    expect(effort?.type).toBe("select")
    if (effort?.type !== "select") throw new Error("expected a select")
    expect(effort.label).toBe("Esfuerzo")
    expect(effort.choices.map((choice) => choice.label)).toEqual([
      "Bajo",
      "Medio",
      "Alto",
      "Muy alto",
      "Máximo",
    ])
    expect(effort.choices.filter((choice) => choice.isDefault).map((c) => c.label)).toEqual([
      "Medio",
    ])
    expect(effort.value).toBe("medium")
    expect(ultracode).toEqual({
      type: "boolean",
      id: "ultracode",
      label: "Ultracode",
      value: false,
    })
    expect(fast).toEqual({ type: "boolean", id: "fastMode", label: "Modo rápido", value: false })
  })

  it("draws nothing for a model without descriptors", () => {
    expect(modelControls(SOL, [])).toEqual([])
  })

  it("shows a saved value the model no longer offers as unavailable and omits it when sending", () => {
    const [effort] = modelControls(OPUS, [{ id: "effort", value: "turbo" }])
    if (effort?.type !== "select") throw new Error("expected a select")
    expect(effort.value).toBe("turbo")
    expect(effort.choices.at(-1)).toMatchObject({ id: "turbo", unavailable: true })
    expect(sendableOptions(OPUS, [{ id: "effort", value: "turbo" }])).toEqual([
      { id: "ultracode", value: false },
      { id: "fastMode", value: false },
    ])
  })

  it("sends the saved values and the defaults of the rest", () => {
    expect(sendableOptions(OPUS, [{ id: "effort", value: "high" }])).toEqual([
      { id: "effort", value: "high" },
      { id: "ultracode", value: false },
      { id: "fastMode", value: false },
    ])
    expect(sendableOptions(OPUS, [{ id: "gone", value: "x" }])).toEqual([
      { id: "effort", value: "medium" },
      { id: "ultracode", value: false },
      { id: "fastMode", value: false },
    ])
  })
})

describe("saved efforts that are no longer levels", () => {
  const ULTRACODE = [{ id: "effort", value: "ultracode" }]
  const ULTRATHINK = [{ id: "effort", value: "ultrathink" }]

  it("reads a saved ultracode as Muy alto with the switch on", () => {
    expect(triggerParts(OPUS, ULTRACODE)).toMatchObject({ effort: "Muy alto", ultracode: true })
    expect(sendableOptions(OPUS, ULTRACODE)).toEqual([
      { id: "effort", value: "xhigh" },
      { id: "ultracode", value: true },
      { id: "fastMode", value: false },
    ])
    expect(keptOptions(OPUS, ULTRACODE)).toEqual([
      { id: "effort", value: "xhigh" },
      { id: "ultracode", value: true },
    ])
  })

  it("keeps the switch off when it was turned off over a saved ultracode", () => {
    const values = [...ULTRACODE, { id: "ultracode", value: false }]
    expect(triggerParts(OPUS, values)).toMatchObject({ effort: "Muy alto", ultracode: false })
  })

  it("keeps Muy alto on a model without the switch", () => {
    const model = {
      ...OPUS,
      optionDescriptors: OPUS.optionDescriptors.filter(({ id }) => id !== "ultracode"),
    }
    expect(sendableOptions(model, ULTRACODE)).toEqual([
      { id: "effort", value: "xhigh" },
      { id: "fastMode", value: false },
    ])
  })

  it("still names and sends a saved ultrathink without listing it", () => {
    const [effort] = modelControls(OPUS, ULTRATHINK)
    if (effort?.type !== "select") throw new Error("expected a select")
    expect(effort.value).toBe("ultrathink")
    expect(effort.choices.map((choice) => choice.id)).not.toContain("ultrathink")
    expect(triggerParts(OPUS, ULTRATHINK).effort).toBe("Ultrathink")
    expect(sendableOptions(OPUS, ULTRATHINK)[0]).toEqual({ id: "effort", value: "ultrathink" })
  })
})

describe("trigger label", () => {
  it("shows the short model name and the effort", () => {
    expect(triggerParts(OPUS, [{ id: "effort", value: "high" }])).toEqual({
      name: "Opus 5.5",
      effort: "Alto",
      fast: false,
      ultracode: false,
    })
    expect(triggerParts(OPUS, [{ id: "fastMode", value: true }])).toMatchObject({
      effort: "Medio",
      fast: true,
    })
    expect(triggerParts(SOL, [])).toEqual({ name: "GPT-6.1 Sol", fast: false, ultracode: false })
  })

  it("fills the effort glyph by level", () => {
    expect(effortLevel(OPUS, [{ id: "effort", value: "low" }])).toBe(1)
    expect(effortLevel(OPUS, [{ id: "effort", value: "max" }])).toBe(5)
    expect(effortLevel(SOL, [])).toBeNull()
  })
})
