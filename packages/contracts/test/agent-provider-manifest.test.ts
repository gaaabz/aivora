import { describe, expect, it } from "vitest"
import {
  type ModelUpdateRequired,
  ProviderEventParseError,
  parseProviderEvent,
} from "../src/agent-provider.ts"

const baseModel = {
  slug: "claude-opus-5-5",
  name: "Claude Opus 5.5",
  optionDescriptors: [],
}

const baseStatus = {
  id: "claude",
  displayName: "Claude",
  enabled: true,
  installed: true,
  version: "2.1.300",
  status: "ready",
  auth: "authenticated",
  models: [baseModel],
  supportedRuntimeModes: ["auto"],
  reportsContextWindow: true,
  checkedAt: "2026-12-09T00:00:00.000Z",
}

function event(status: Record<string, unknown>): unknown {
  return { seq: 1, type: "provider.status", provider: status }
}

describe("provider status model catalog fields", () => {
  it("accepts the new optional model and status fields", () => {
    const status = {
      ...baseStatus,
      modelsRetained: true,
      modelCatalogUpdatedAt: "2026-12-06T09:00:00.000Z",
      modelsUpdateRequired: [{ slug: "claude-new-1", name: "Claude New 1", minVersion: "2.2.0" }],
      models: [
        {
          ...baseModel,
          shortName: "Opus 5.5",
          aliases: ["opus"],
          badge: "new",
          isDefault: true,
          isLegacy: false,
          isCustom: true,
          contextWindowTokens: 1_000_000,
        },
      ],
    }
    expect(parseProviderEvent(event(status))).toMatchObject({ kind: "event" })
  })

  it("accepts a status carrying the named update-required type", () => {
    const update: ModelUpdateRequired = {
      slug: "claude-new-2",
      name: "Claude New 2",
      minVersion: "2.3.0",
    }
    const status = { ...baseStatus, modelsUpdateRequired: [update] }
    expect(parseProviderEvent(event(status))).toMatchObject({ kind: "event" })
  })

  it("accepts an older status without the new fields", () => {
    expect(parseProviderEvent(event(baseStatus))).toMatchObject({ kind: "event" })
  })

  const wrongTypes: readonly [string, Record<string, unknown>][] = [
    ["badge not new", { models: [{ ...baseModel, badge: "old" }] }],
    [
      "contextWindowTokens not a number",
      { models: [{ ...baseModel, contextWindowTokens: "big" }] },
    ],
    ["aliases not strings", { models: [{ ...baseModel, aliases: [1] }] }],
    ["modelsRetained not a boolean", { modelsRetained: "yes" }],
    ["modelCatalogUpdatedAt not a string", { modelCatalogUpdatedAt: 3 }],
    [
      "modelsUpdateRequired with a wrong field type",
      { modelsUpdateRequired: [{ slug: 1, name: "x", minVersion: "2.0.0" }] },
    ],
  ]
  for (const [name, patch] of wrongTypes) {
    it(`rejects ${name}`, () => {
      expect(() => parseProviderEvent(event({ ...baseStatus, ...patch }))).toThrow(
        ProviderEventParseError,
      )
    })
  }
})
