import type { ProviderModel, ProviderStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  type ChatSelection,
  resolveSelection,
  searchModels,
  selectModel,
  visibleModels,
} from "../model-picker"
import { ModelPickerPanel, ModelTrigger } from "../model-picker-view"

const NO_FAVORITES: ReadonlySet<string> = new Set()

function provider(overrides: Partial<ProviderStatus> & Pick<ProviderStatus, "id">): ProviderStatus {
  return {
    instanceId: overrides.instanceId ?? overrides.id,
    continuationKey:
      overrides.continuationKey ??
      `${overrides.id}:instance:${overrides.instanceId ?? overrides.id}`,
    displayName: overrides.id === "claude" ? "Claude" : "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: "authenticated",
    models: [],
    supportedRuntimeModes: [],
    reportsContextWindow: true,
    checkedAt: "2026-12-09T00:00:00Z",
    ...overrides,
  }
}

const NEW_DEFAULT: ProviderModel = {
  slug: "claude-sonnet-5-5",
  name: "Claude Sonnet 5.5",
  shortName: "Sonnet 5.5",
  badge: "new",
  isDefault: true,
  contextWindowTokens: 1_000_000,
  optionDescriptors: [],
}
const CUSTOM: ProviderModel = {
  slug: "my-model",
  name: "My Model",
  isCustom: true,
  optionDescriptors: [],
}
const LEGACY: ProviderModel = {
  slug: "claude-opus-4-8",
  name: "Claude Opus 4.8",
  isLegacy: true,
  optionDescriptors: [],
}
const CLAUDE = provider({
  id: "claude",
  models: [
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      aliases: ["opus"],
      optionDescriptors: [],
    },
    NEW_DEFAULT,
    CUSTOM,
    LEGACY,
  ],
  modelsUpdateRequired: [{ slug: "claude-fable-9", name: "Claude Fable 9", minVersion: "2.2.0" }],
})

const SELECTION: ChatSelection = {
  providerId: "claude",
  model: "claude-opus-5-5",
  options: [],
  runtimeMode: "full-access",
  interactionMode: "default",
}

function slugs(models: readonly { readonly slug: string }[]): string[] {
  return models.map((model) => model.slug)
}

function renderPanel(overrides: Partial<Parameters<typeof ModelPickerPanel>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(ModelPickerPanel, {
      providers: [CLAUDE],
      selection: SELECTION,
      lock: null,
      tab: "claude",
      query: "",
      onTab: () => undefined,
      onQuery: () => undefined,
      onModel: () => undefined,
      onOption: () => undefined,
      ...overrides,
    }),
  )
}

describe("catalog labels", () => {
  it("carries Nuevo, Predeterminado and Personalizado per model", () => {
    const models = visibleModels([CLAUDE], "claude", "", null, NO_FAVORITES, SELECTION)
    expect(models.find((model) => model.slug === "claude-sonnet-5-5")?.labels).toEqual([
      "Nuevo",
      "Predeterminado",
    ])
    expect(models.find((model) => model.slug === "my-model")?.labels).toEqual(["Personalizado"])
    expect(models.find((model) => model.slug === "claude-opus-5-5")?.labels).toEqual([])
  })

  it("renders the labels and the short name in the panel", () => {
    const html = renderPanel()
    expect(html).toContain(">Nuevo<")
    expect(html).toContain(">Predeterminado<")
    expect(html).toContain(">Personalizado<")
    expect(html).toContain(">Sonnet 5.5<")
    expect(html).not.toContain(">Claude Sonnet 5.5<")
  })
})

describe("legacy models", () => {
  it("hides them unless they are the current model of the thread", () => {
    expect(
      slugs(visibleModels([CLAUDE], "claude", "", null, NO_FAVORITES, SELECTION)),
    ).not.toContain("claude-opus-4-8")
    const current: ChatSelection = { ...SELECTION, model: "claude-opus-4-8" }
    expect(slugs(visibleModels([CLAUDE], "claude", "", null, NO_FAVORITES, current))).toContain(
      "claude-opus-4-8",
    )
    expect(slugs(searchModels([CLAUDE], "opus 4.8", NO_FAVORITES, SELECTION))).toEqual([])
    expect(slugs(searchModels([CLAUDE], "opus 4.8", NO_FAVORITES, current))).toEqual([
      "claude-opus-4-8",
    ])
  })

  it("hides a legacy favorite unless it is current", () => {
    const favorites = new Set(["claude:claude-opus-4-8"])
    expect(visibleModels([CLAUDE], "fav", "", null, favorites, SELECTION)).toEqual([])
    expect(
      slugs(
        visibleModels([CLAUDE], "fav", "", null, favorites, {
          ...SELECTION,
          model: "claude-opus-4-8",
        }),
      ),
    ).toEqual(["claude-opus-4-8"])
  })
})

describe("modelsUpdateRequired", () => {
  it("lists them disabled with the Requiere label", () => {
    const models = visibleModels([CLAUDE], "claude", "", null, NO_FAVORITES, SELECTION)
    const blocked = models.find((model) => model.slug === "claude-fable-9")
    expect(blocked).toMatchObject({
      name: "Claude Fable 9",
      disabled: true,
      requiresLabel: "Requiere Claude ≥ 2.2.0",
    })
    expect(slugs(models).at(-1)).toBe("claude-fable-9")
  })

  it("renders the label and refuses to select the model", () => {
    expect(renderPanel()).toContain("Requiere Claude ≥ 2.2.0")
    expect(selectModel(SELECTION, [CLAUDE], "claude", "claude-fable-9")).toBe(SELECTION)
  })
})

describe("initial model", () => {
  it("starts on the catalog default marked isDefault", () => {
    expect(resolveSelection(undefined, [CLAUDE])?.model).toBe("claude-sonnet-5-5")
  })

  it("keeps DEFAULT_MODELS as the fallback when nothing is marked", () => {
    const unmarked = provider({
      ...CLAUDE,
      models: CLAUDE.models.map((m) => ({ ...m, isDefault: undefined })),
    })
    expect(resolveSelection(undefined, [unmarked])?.model).toBe("claude-opus-5-5")
  })
})

describe("trigger short name", () => {
  it("shows the catalog short name in the trigger", () => {
    const html = renderToStaticMarkup(
      createElement(ModelTrigger, {
        providers: [CLAUDE],
        selection: { ...SELECTION, model: "claude-sonnet-5-5" },
        open: false,
      }),
    )
    expect(html).toContain(">Sonnet 5.5<")
  })
})

describe("search", () => {
  it("matches aliases and the update-required models", () => {
    expect(slugs(searchModels([CLAUDE], "opus", NO_FAVORITES, SELECTION))).toContain(
      "claude-opus-5-5",
    )
    expect(searchModels([CLAUDE], "fable 9", NO_FAVORITES, SELECTION)).toMatchObject([
      { slug: "claude-fable-9", disabled: true },
    ])
  })
})
