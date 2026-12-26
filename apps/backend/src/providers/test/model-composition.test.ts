import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderCustomModel, ProviderModel } from "@aivora/contracts"
import { afterAll, describe, expect, it, vi } from "vitest"
import {
  type DetectedProviderId,
  manifestContextWindowTokens,
  type ReportedModel,
} from "../catalog.ts"
import {
  type CodexModelListClient,
  codexCacheFetchedAtMs,
  listCodexModels,
  listCodexModelsWithCache,
  waitForCodexCacheFresh,
} from "../codex/codex-probe.ts"
import {
  composeProviderModels,
  modelFamily,
  readLastGood,
  writeLastGood,
} from "../model-composition.ts"
import { type ModelManifest, parseModelManifest } from "../model-manifest.ts"
import { createProviderRegistry, type ProviderProbe } from "../registry.ts"
import { createProviderSettingsStore, type ProviderSettingsStore } from "../settings-store.ts"

const NOW = Date.parse("2026-12-09T00:00:00Z")
const DAY_MS = 24 * 60 * 60 * 1000

const root = mkdtempSync(join(tmpdir(), "aivora-compose-"))
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function parse(raw: unknown): ModelManifest {
  const manifest = parseModelManifest(raw)
  if (manifest === undefined) throw new Error("fixture manifest rejected")
  return manifest
}

function claudeManifest(models: unknown[], extra: Record<string, unknown> = {}): ModelManifest {
  return parse({ version: 1, providers: { claudeAgent: { profiles: {}, ...extra, models } } })
}

function codexManifest(models: unknown[], extra: Record<string, unknown> = {}): ModelManifest {
  return parse({ version: 1, providers: { codex: { profiles: {}, ...extra, models } } })
}

function claudeModel(slug: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { slug, name: slug, status: "current", ...extra }
}

function codexModel(slug: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { slug, name: slug, status: "current", ...extra }
}

function bySlug(models: readonly ProviderModel[], slug: string): ProviderModel {
  const found = models.find((model) => model.slug === slug)
  if (found === undefined) throw new Error(`missing model ${slug}`)
  return found
}

describe("claude composition", () => {
  const versioned = claudeManifest(
    [
      claudeModel("a-free"),
      claudeModel("b-min", {
        name: "B Min",
        adapter: { claudeCode: { minVersion: "2.0.0" } },
      }),
      claudeModel("c-band", {
        name: "C Band",
        adapter: { claudeCode: { minVersion: "2.5.0", maxVersionExclusive: "3.0.0" } },
      }),
    ],
    { defaults: { chat: "a-free" } },
  )

  it("filters catalog models by min and maxExclusive version bands", () => {
    const inside = composeProviderModels({
      providerId: "claude",
      version: "2.5.0",
      reported: [],
      manifest: versioned,
      nowMs: NOW,
    })
    expect(inside.models.map((model) => model.slug)).toEqual(["a-free", "b-min", "c-band"])
    const atMax = composeProviderModels({
      providerId: "claude",
      version: "3.0.0",
      reported: [],
      manifest: versioned,
      nowMs: NOW,
    })
    expect(atMax.models.map((model) => model.slug)).toEqual(["a-free", "b-min"])
    expect(atMax.modelsUpdateRequired).toEqual([])
  })

  it("excludes banded models when the version is unknown or below the minimum", () => {
    for (const version of ["1.0.0", null]) {
      const result = composeProviderModels({
        providerId: "claude",
        version,
        reported: [],
        manifest: versioned,
        nowMs: NOW,
      })
      expect(result.models.map((model) => model.slug)).toEqual(["a-free"])
      expect(result.modelsUpdateRequired).toEqual([
        { slug: "b-min", name: "B Min", minVersion: "2.0.0" },
        { slug: "c-band", name: "C Band", minVersion: "2.5.0" },
      ])
    }
  })

  it("builds the exact update message from the lowest minimum version", () => {
    const result = composeProviderModels({
      providerId: "claude",
      version: "1.2.3",
      reported: [],
      manifest: versioned,
      nowMs: NOW,
    })
    expect(result.updateMessage).toBe(
      "Claude Agent CLI v1.2.3 es demasiado antiguo para B Min. Actualiza a v2.0.0 o superior.",
    )
    const unknown = composeProviderModels({
      providerId: "claude",
      version: null,
      reported: [],
      manifest: versioned,
      nowMs: NOW,
    })
    expect(unknown.updateMessage).toBeUndefined()
  })

  it("dedupes reported models by slug, alias and resolvedModel, ignoring default", () => {
    const manifest = claudeManifest(
      [claudeModel("opus", { aliases: ["op"] }), claudeModel("sonnet")],
      { defaults: { chat: "opus" } },
    )
    const reported: ReportedModel[] = [
      { slug: "OPUS" },
      { slug: "op" },
      { slug: "mystery", resolvedModel: "opus[1m]" },
      { slug: "default" },
      { slug: "  " },
      { slug: "mine" },
    ]
    const result = composeProviderModels({
      providerId: "claude",
      version: "2.1.300",
      reported,
      customModels: [{ slug: "mine", name: "Mine" }],
      manifest,
      nowMs: NOW,
    })
    expect(result.models.map((model) => model.slug)).toEqual(["opus", "sonnet", "mine"])
    expect(bySlug(result.models, "mine").isCustom).toBe(true)
  })

  it("adds effort descriptors to unknown reported models with Default first", () => {
    const manifest = claudeManifest([claudeModel("opus")], { defaults: { chat: "opus" } })
    const result = composeProviderModels({
      providerId: "claude",
      version: "2.1.300",
      reported: [
        { slug: "new-1", supportsEffort: true, efforts: ["low", "weird", "low", "default"] },
        { slug: "no-levels", supportsEffort: true, efforts: [] },
        { slug: "suppressed", supportsEffort: false, efforts: ["low"] },
        { slug: "levels-only", efforts: ["max"] },
      ],
      manifest,
      nowMs: NOW,
    })
    const descriptor = bySlug(result.models, "new-1").optionDescriptors[0]
    expect(descriptor?.type).toBe("select")
    if (descriptor?.type === "select") {
      expect(descriptor.options.map((option) => [option.id, option.label])).toEqual([
        ["default", "Default"],
        ["low", "Low"],
        ["weird", "weird"],
      ])
      expect(descriptor.options[0]?.isDefault).toBe(true)
    }
    expect(bySlug(result.models, "no-levels").optionDescriptors).toEqual([])
    expect(bySlug(result.models, "suppressed").optionDescriptors).toEqual([])
    expect(bySlug(result.models, "levels-only").optionDescriptors).toEqual([])
  })

  it("renames listed models from customs, strips matching aliases and drops repeats", () => {
    const manifest = claudeManifest(
      [
        claudeModel("opus", { name: "Opus", shortName: "Op", aliases: ["op", "mine"] }),
        claudeModel("sonnet"),
      ],
      { defaults: { chat: "opus" } },
    )
    const result = composeProviderModels({
      providerId: "claude",
      version: "2.1.300",
      reported: [],
      customModels: [
        { slug: "opus", name: "My Opus" },
        { slug: " mine ", name: "Mine" },
        { slug: "mine", name: "Duplicate" },
        { slug: " ", name: "Blank" },
      ],
      manifest,
      nowMs: NOW,
    })
    const opus = bySlug(result.models, "opus")
    expect(opus.name).toBe("My Opus")
    expect(opus.shortName).toBeUndefined()
    expect(opus.aliases).toEqual(["op"])
    expect(opus.isCustom).toBeUndefined()
    const mine = bySlug(result.models, "mine")
    expect(mine.name).toBe("Mine")
    expect(mine.isCustom).toBe(true)
    expect(result.models.map((model) => model.slug)).toEqual(["opus", "sonnet", "mine"])
  })

  it("marks defaults.chat and falls back to the first non-custom model", () => {
    const manifest = claudeManifest(
      [
        claudeModel("opus"),
        claudeModel("sonnet", { adapter: { claudeCode: { minVersion: "9.9.9" } } }),
      ],
      { defaults: { chat: "sonnet" } },
    )
    const present = composeProviderModels({
      providerId: "claude",
      version: "9.9.10",
      reported: [],
      manifest,
      nowMs: NOW,
    })
    expect(bySlug(present.models, "sonnet").isDefault).toBe(true)
    const missing = composeProviderModels({
      providerId: "claude",
      version: "1.0.0",
      reported: [],
      customModels: [{ slug: "aaa-first", name: "Custom First" }],
      manifest,
      nowMs: NOW,
    })
    expect(missing.models[0]?.isDefault).toBe(true)
    expect(missing.models.find((model) => model.isDefault)?.slug).toBe("opus")
  })

  it("keeps legacy catalog models flagged and badges fresh current releases", () => {
    const recent = new Date(NOW - 3 * DAY_MS).toISOString()
    const boundary = new Date(NOW - 7 * DAY_MS).toISOString()
    const future = new Date(NOW + DAY_MS).toISOString()
    const manifest = claudeManifest(
      [
        claudeModel("fresh", { releasedAt: recent }),
        claudeModel("edge", { releasedAt: boundary }),
        claudeModel("future", { releasedAt: future }),
        claudeModel("junk", { releasedAt: "not-a-date" }),
        claudeModel("old", { status: "legacy", releasedAt: recent }),
      ],
      { defaults: { chat: "fresh" } },
    )
    const result = composeProviderModels({
      providerId: "claude",
      version: "2.1.300",
      reported: [],
      manifest,
      nowMs: NOW,
    })
    expect(bySlug(result.models, "fresh").badge).toBe("new")
    expect(bySlug(result.models, "edge").badge).toBeUndefined()
    expect(bySlug(result.models, "future").badge).toBeUndefined()
    expect(bySlug(result.models, "junk").badge).toBeUndefined()
    const old = bySlug(result.models, "old")
    expect(old.isLegacy).toBe(true)
    expect(old.badge).toBeUndefined()
  })

  it("offers each model only the effort levels its profile declares", () => {
    const level = (id: string, isDefault = false) => ({
      id,
      label: id,
      ...(isDefault ? { isDefault } : {}),
    })
    const profile = (options: readonly object[]) => ({
      capabilities: {
        optionDescriptors: [
          { type: "select", id: "effort", options, promptInjectedValues: ["ultrathink"] },
        ],
      },
    })
    const manifest = claudeManifest(
      [
        claudeModel("few", { profile: "few" }),
        claudeModel("full", { profile: "full" }),
        claudeModel("ultra", { profile: "ultra" }),
        claudeModel("none", { profile: "none" }),
      ],
      {
        defaults: { chat: "full" },
        profiles: {
          few: profile([level("low"), level("high", true), level("max"), level("ultrathink")]),
          full: profile([level("high"), level("xhigh"), level("ultracode"), level("max", true)]),
          ultra: profile([level("high"), level("ultracode", true)]),
          none: { capabilities: { optionDescriptors: [] } },
        },
      },
    )
    const result = composeProviderModels({
      providerId: "claude",
      version: "2.1.300",
      reported: [],
      manifest,
      nowMs: NOW,
    })
    const levels = (slug: string) => {
      const [effort] = bySlug(result.models, slug).optionDescriptors
      if (effort?.type !== "select") throw new Error("missing effort descriptor")
      return { ids: effort.options.map(({ id }) => id), current: effort.currentValue }
    }
    const ultracode = { type: "boolean", id: "ultracode", label: "Ultracode" }
    expect(levels("few")).toEqual({ ids: ["low", "high", "max", "ultrathink"], current: "high" })
    expect(bySlug(result.models, "few").optionDescriptors).toHaveLength(1)
    expect(levels("full")).toEqual({ ids: ["high", "xhigh", "max"], current: "max" })
    expect(bySlug(result.models, "full").optionDescriptors[1]).toEqual(ultracode)
    expect(levels("ultra")).toEqual({ ids: ["high", "xhigh"], current: "xhigh" })
    expect(bySlug(result.models, "ultra").optionDescriptors[1]).toEqual({
      ...ultracode,
      currentValue: true,
    })
    expect(bySlug(result.models, "none").optionDescriptors).toEqual([])
  })

  it("carries shortName and the profile fixed context window", () => {
    const manifest = claudeManifest([claudeModel("opus", { shortName: "Op", profile: "big" })], {
      defaults: { chat: "opus" },
      profiles: {
        big: { adapter: { claudeCode: { fixedContextWindowTokens: 1_000_000 } } },
      },
    })
    const result = composeProviderModels({
      providerId: "claude",
      version: "2.1.300",
      reported: [],
      manifest,
      nowMs: NOW,
    })
    const opus = bySlug(result.models, "opus")
    expect(opus.shortName).toBe("Op")
    expect(opus.contextWindowTokens).toBe(1_000_000)
  })

  it("resolves the fixed context window by slug and alias for usage reporting", () => {
    const manifest = claudeManifest(
      [claudeModel("opus", { aliases: ["opus-alias"], profile: "big" }), claudeModel("plain")],
      {
        defaults: { chat: "opus" },
        profiles: {
          big: { adapter: { claudeCode: { fixedContextWindowTokens: 200_000 } } },
        },
      },
    )
    expect(manifestContextWindowTokens(manifest, "claude", "opus")).toBe(200_000)
    expect(manifestContextWindowTokens(manifest, "claude", "opus-alias")).toBe(200_000)
    expect(manifestContextWindowTokens(manifest, "claude", "opus[1m]")).toBe(200_000)
    expect(manifestContextWindowTokens(manifest, "claude", "plain")).toBeUndefined()
    expect(manifestContextWindowTokens(manifest, "claude", "missing")).toBeUndefined()
  })
})

describe("codex composition", () => {
  it("uses discovery as the source of truth and the codex default", () => {
    const manifest = codexManifest(
      [codexModel("catalog-only"), codexModel("disc-2", { name: "Disc Two" })],
      { defaults: { chat: "disc-2" } },
    )
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [{ slug: "disc-1", isDefault: true }, { slug: "disc-2" }],
      manifest,
      nowMs: NOW,
    })
    expect(result.models.map((model) => model.slug)).toEqual(["disc-1", "disc-2"])
    expect(bySlug(result.models, "disc-1").isDefault).toBe(true)
    expect(bySlug(result.models, "disc-2").isDefault).toBeUndefined()
    expect(result.discoveryOk).toBe(true)
  })

  it("uses defaults.chat only when codex reports no default", () => {
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [{ slug: "disc-1" }, { slug: "disc-2" }],
      manifest: codexManifest([codexModel("disc-2")], { defaults: { chat: "disc-2" } }),
      nowMs: NOW,
    })
    expect(result.models.find((model) => model.isDefault)?.slug).toBe("disc-2")
  })

  it("marks the bundled default when discovery fails, whatever the manifest prefers", () => {
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.179.0",
      reported: undefined,
      manifest: codexManifest([codexModel("gpt-6.1-sol"), codexModel("gpt-6-luna")], {
        defaults: { chat: "gpt-6.1-sol" },
      }),
      nowMs: NOW,
    })
    expect(result.models.filter((model) => model.isDefault).map((model) => model.slug)).toEqual([
      "gpt-6-luna",
    ])
  })

  it("keeps the codex default when defaults.chat is not discovered", () => {
    const manifest = codexManifest([codexModel("other")], { defaults: { chat: "other" } })
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [{ slug: "disc-1", isDefault: true }],
      manifest,
      nowMs: NOW,
    })
    expect(bySlug(result.models, "disc-1").isDefault).toBe(true)
  })

  it("inherits catalog badge, shortName, aliases and context window for discovered slugs", () => {
    const recent = new Date(NOW - 2 * DAY_MS).toISOString()
    const stale = new Date(NOW - 10 * DAY_MS).toISOString()
    const manifest = codexManifest(
      [
        codexModel("disc-1", {
          shortName: "D One",
          aliases: ["d1-alias"],
          releasedAt: recent,
          profile: "big",
        }),
        codexModel("disc-stale", { releasedAt: stale }),
        codexModel("disc-legacy", {
          status: "legacy",
          shortName: "Old D",
          releasedAt: recent,
        }),
      ],
      {
        defaults: { chat: "disc-1" },
        profiles: {
          big: { adapter: { claudeCode: { fixedContextWindowTokens: 272000 } } },
        },
      },
    )
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [
        { slug: "unknown-1", isDefault: true },
        { slug: "disc-1" },
        { slug: "disc-stale" },
        { slug: "disc-legacy" },
      ],
      manifest,
      nowMs: NOW,
    })
    const disc1 = bySlug(result.models, "disc-1")
    expect(disc1.badge).toBe("new")
    expect(disc1.shortName).toBe("D One")
    expect(disc1.aliases).toEqual(["d1-alias"])
    expect(disc1.contextWindowTokens).toBe(272000)
    expect(disc1.isDefault).toBeUndefined()
    expect(bySlug(result.models, "unknown-1").isDefault).toBe(true)
    expect(bySlug(result.models, "unknown-1").badge).toBeUndefined()
    expect(bySlug(result.models, "disc-stale").badge).toBeUndefined()
    const legacy = bySlug(result.models, "disc-legacy")
    expect(legacy.isLegacy).toBe(true)
    expect(legacy.badge).toBeUndefined()
    expect(legacy.shortName).toBe("Old D")
  })

  it("classifies legacy by exact slug and by family", () => {
    expect(modelFamily("gpt-5-codex-mini")).toBe("gpt-5")
    expect(modelFamily("gpt-4o-mini")).toBe("gpt-4o")
    const manifest = codexManifest([
      codexModel("gpt-5-codex-mini", { status: "legacy" }),
      codexModel("o3", { status: "legacy" }),
      codexModel("gpt-6"),
    ])
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [{ slug: "gpt-5-codex" }, { slug: "o3" }, { slug: "gpt-6" }],
      manifest,
      nowMs: NOW,
    })
    expect(bySlug(result.models, "gpt-5-codex").isLegacy).toBe(true)
    expect(bySlug(result.models, "o3").isLegacy).toBe(true)
    expect(bySlug(result.models, "gpt-6").isLegacy).toBeUndefined()
  })

  it("lets customs inherit the descriptors of the first discovered model", () => {
    const descriptors = [
      { type: "select" as const, id: "reasoningEffort", label: "Reasoning", options: [] },
    ]
    const manifest = codexManifest([codexModel("disc-1")])
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [{ slug: "disc-1", optionDescriptors: descriptors }],
      customModels: [
        { slug: "disc-1", name: "Renamed" },
        { slug: "custom-1", name: "Custom One" },
      ],
      manifest,
      nowMs: NOW,
    })
    expect(bySlug(result.models, "disc-1").name).toBe("Renamed")
    expect(bySlug(result.models, "custom-1").optionDescriptors).toEqual(descriptors)
    expect(bySlug(result.models, "custom-1").isCustom).toBe(true)
  })

  it("falls back to current catalog models filtered by minimum version", () => {
    const recent = new Date(NOW - 2 * DAY_MS).toISOString()
    const manifest = codexManifest(
      [
        codexModel("g1", { releasedAt: recent, adapter: { codex: { minVersion: "0.150.0" } } }),
        codexModel("g2", { name: "G Two", adapter: { codex: { minVersion: "0.200.0" } } }),
        codexModel("old", { status: "legacy" }),
      ],
      { defaults: { chat: "g1" } },
    )
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.160.0",
      reported: undefined,
      manifest,
      nowMs: NOW,
    })
    expect(result.models.map((model) => model.slug)).toEqual(["g1"])
    expect(bySlug(result.models, "g1").badge).toBe("new")
    expect(result.modelsUpdateRequired).toEqual([
      { slug: "g2", name: "G Two", minVersion: "0.200.0" },
    ])
    expect(result.updateMessage).toBe(
      "Codex CLI v0.160.0 es demasiado antiguo para G Two. Actualiza a v0.200.0 o superior.",
    )
    expect(result.discoveryOk).toBe(false)
    const unknown = composeProviderModels({
      providerId: "codex",
      version: null,
      reported: undefined,
      manifest,
      nowMs: NOW,
    })
    expect(unknown.models).toEqual([])
  })

  it("never returns an empty list when discovery is empty but the catalog has models", () => {
    const manifest = codexManifest([codexModel("g1")])
    const result = composeProviderModels({
      providerId: "codex",
      version: "0.156.0",
      reported: [],
      manifest,
      nowMs: NOW,
    })
    expect(result.models.map((model) => model.slug)).toEqual(["g1"])
  })
})

function fakeListClient(
  pages: unknown[],
  accountType: string,
): CodexModelListClient & { calls: string[]; cursors: unknown[] } {
  const calls: string[] = []
  const cursors: unknown[] = []
  let page = 0
  return {
    calls,
    cursors,
    request: async <T = unknown>(method: string, params: unknown): Promise<T> => {
      calls.push(method)
      if (method === "account/read") {
        return { account: { type: accountType } } as T
      }
      if (method === "model/list") {
        const seen = params as { cursor?: unknown }
        cursors.push(seen.cursor ?? null)
        const current = pages[Math.min(page, pages.length - 1)]
        page += 1
        return current as T
      }
      throw new Error(`unexpected ${method}`)
    },
  }
}

describe("the codex model list probe", () => {
  it("concatenates paginated model/list pages", async () => {
    const client = fakeListClient(
      [
        {
          data: [
            {
              model: "gpt-a",
              displayName: "GPT A",
              isDefault: true,
              supportedReasoningEfforts: [{ reasoningEffort: "low" }],
              defaultReasoningEffort: "low",
              serviceTiers: ["fast"],
            },
          ],
          nextCursor: "c2",
        },
        { data: [{ model: "gpt-b", displayName: "GPT B" }], nextCursor: null },
      ],
      "apiKey",
    )
    const models = await listCodexModels(client)
    expect(models.map((model) => model.slug)).toEqual(["gpt-a", "gpt-b"])
    expect(client.cursors).toEqual([null, "c2"])
    expect(models[0]?.isDefault).toBe(true)
    const tier = models[0]?.optionDescriptors?.find((d) => d.id === "serviceTier")
    if (tier?.type !== "select") throw new Error("missing service tier descriptor")
    expect(tier.options).toEqual([
      { id: "standard", label: "Standard", isDefault: true },
      { id: "fast", label: "Fast" },
    ])
    expect(tier.currentValue).toBe("standard")
  })

  it("parses cache fetched_at values", () => {
    expect(codexCacheFetchedAtMs(1_700_000_000)).toBe(1_700_000_000_000)
    expect(codexCacheFetchedAtMs(1_700_000_000_000)).toBe(1_700_000_000_000)
    expect(codexCacheFetchedAtMs("2026-12-09T00:00:00.000Z")).toBe(NOW)
    expect(codexCacheFetchedAtMs("junk")).toBeUndefined()
    expect(codexCacheFetchedAtMs(undefined)).toBeUndefined()
  })

  it("waits for a fresh cache and times out without one", async () => {
    let clock = 10_000
    const readings = [undefined, 500, 1_500]
    let index = 0
    const fresh = await waitForCodexCacheFresh("/home", 1_000, {
      nowMs: () => clock,
      sleepMs: async (ms) => {
        clock += ms
      },
      readFetchedAtMs: () => readings[Math.min(index++, readings.length - 1)],
      timeoutMs: 3_000,
      pollMs: 100,
    })
    expect(fresh).toBe(true)
    let clock2 = 10_000
    const stale = await waitForCodexCacheFresh("/home", 1_000, {
      nowMs: () => clock2,
      sleepMs: async (ms) => {
        clock2 += ms
      },
      readFetchedAtMs: () => 500,
      timeoutMs: 300,
      pollMs: 100,
    })
    expect(stale).toBe(false)
  })

  it("re-lists for ChatGPT accounts once the cache is fresh", async () => {
    const client = fakeListClient(
      [
        { data: [{ model: "stale-1", displayName: "Stale" }], nextCursor: null },
        { data: [{ model: "fresh-1", displayName: "Fresh" }], nextCursor: null },
      ],
      "chatgpt",
    )
    const models = await listCodexModelsWithCache(
      client,
      { launchedAtMs: 100, codexHome: "/home" },
      {
        readFetchedAtMs: () => 500,
        sleepMs: async () => undefined,
        nowMs: () => 200,
      },
    )
    expect(models.map((model) => model.slug)).toEqual(["fresh-1"])
    expect(client.calls.filter((call) => call === "model/list")).toHaveLength(2)
  })

  it("keeps the first list with a warning when the cache never refreshes", async () => {
    const warn = vi.fn()
    const client = fakeListClient(
      [{ data: [{ model: "stale-1", displayName: "Stale" }], nextCursor: null }],
      "chatgpt",
    )
    let clock = 0
    const models = await listCodexModelsWithCache(
      client,
      { launchedAtMs: 1_000, codexHome: "/home" },
      {
        readFetchedAtMs: () => 10,
        sleepMs: async (ms) => {
          clock += ms
        },
        nowMs: () => clock,
        timeoutMs: 200,
        pollMs: 100,
        warn,
      },
    )
    expect(models.map((model) => model.slug)).toEqual(["stale-1"])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(client.calls.filter((call) => call === "model/list")).toHaveLength(1)
  })

  it("lists once for non-ChatGPT accounts", async () => {
    const client = fakeListClient(
      [{ data: [{ model: "only-1", displayName: "Only" }], nextCursor: null }],
      "apiKey",
    )
    const models = await listCodexModelsWithCache(
      client,
      { launchedAtMs: 0, codexHome: "/home" },
      {
        readFetchedAtMs: () => 999_999,
      },
    )
    expect(models.map((model) => model.slug)).toEqual(["only-1"])
    expect(client.calls.filter((call) => call === "model/list")).toHaveLength(1)
  })
})

function setCustoms(
  settings: ProviderSettingsStore,
  id: DetectedProviderId,
  customs: readonly ProviderCustomModel[],
): void {
  const view = settings.view()
  const entry = view.instances?.[id] ?? { driver: id }
  settings.save({
    ...view,
    instances: {
      ...(view.instances ?? {}),
      [id]: { ...entry, config: { ...entry.config, customModels: [...customs] } },
    },
  })
}

function harness(dataDir?: string) {
  const dir = mkdtempSync(join(tmpdir(), "aivora-retention-"))
  const settings = createProviderSettingsStore({ dir })
  const registry = createProviderRegistry({
    settings,
    env: {},
    versionProbe: async (command) => ({
      kind: "ok",
      version: command === "codex" ? "0.156.0" : "2.1.300",
    }),
    now: () => new Date(NOW),
    ...(dataDir === undefined ? {} : { dataDir }),
  })
  return { dir, settings, registry }
}

describe("retention and last-good", () => {
  it("keeps non-custom models with modelsRetained after a ready check fails discovery", async () => {
    const dataDir = join(root, "retention-a")
    const { settings, registry } = harness(dataDir)
    setCustoms(settings, "claude", [{ slug: "mine", name: "Mine" }])
    let failing = false
    const probe: ProviderProbe = {
      probeAuth: async () => ({ status: "authenticated" }),
      probeModels: async () => {
        if (failing) throw new Error("sdk down")
        return [{ slug: "claude-new-1", efforts: ["max"] }]
      },
    }
    registry.registerProbe("claude", probe)
    const ready = (await registry.refresh("claude")).find((s) => s.id === "claude")
    expect(ready?.models.map((m) => m.slug)).toContain("claude-new-1")
    expect(ready?.models.map((m) => m.slug)).toContain("mine")
    expect(ready?.modelsRetained).toBeUndefined()
    const lastGood = join(dataDir, "model-catalog", "last-good", "claude.json")
    expect(existsSync(lastGood)).toBe(true)
    const stored = JSON.parse(readFileSync(lastGood, "utf8")) as {
      enabled: boolean
      models: ProviderModel[]
    }
    expect(stored.enabled).toBe(true)
    expect(stored.models.map((m) => m.slug)).not.toContain("mine")
    failing = true
    setCustoms(settings, "claude", [{ slug: "other", name: "Other" }])
    const retained = (await registry.refresh("claude")).find((s) => s.id === "claude")
    expect(retained?.modelsRetained).toBe(true)
    expect(retained?.models.map((m) => m.slug)).toContain("claude-new-1")
    expect(retained?.models.map((m) => m.slug)).not.toContain("mine")
    expect(retained?.models.map((m) => m.slug)).toContain("other")
  })

  it("falls back to last-good without a previous check in this process", async () => {
    const dataDir = join(root, "retention-b")
    const first = harness(dataDir)
    first.registry.registerProbe("claude", {
      probeAuth: async () => ({ status: "authenticated" }),
      probeModels: async () => [{ slug: "claude-new-9", efforts: [] }],
    })
    await first.registry.refresh("claude")
    const second = harness(dataDir)
    second.registry.registerProbe("claude", {
      probeAuth: async () => ({ status: "authenticated" }),
      probeModels: async () => {
        throw new Error("sdk down")
      },
    })
    const status = (await second.registry.refresh("claude")).find((s) => s.id === "claude")
    expect(status?.modelsRetained).toBe(true)
    expect(status?.models.map((m) => m.slug)).toContain("claude-new-9")
  })

  it("ignores a last-good file whose enabled flag does not match", async () => {
    const dataDir = join(root, "retention-c")
    mkdirSync(join(dataDir, "model-catalog", "last-good"), { recursive: true })
    writeFileSync(
      join(dataDir, "model-catalog", "last-good", "claude.json"),
      `${JSON.stringify({
        enabled: false,
        models: [{ slug: "ghost", name: "Ghost", optionDescriptors: [] }],
      })}\n`,
    )
    expect(readLastGood(dataDir, "claude", true)).toBeUndefined()
    const { registry } = harness(dataDir)
    registry.registerProbe("claude", {
      probeAuth: async () => ({ status: "authenticated" }),
      probeModels: async () => {
        throw new Error("sdk down")
      },
    })
    const status = (await registry.refresh("claude")).find((s) => s.id === "claude")
    expect(status?.models.map((m) => m.slug)).not.toContain("ghost")
    expect(status?.modelsRetained).toBeUndefined()
    expect(status?.models.length).toBeGreaterThan(0)
  })

  it("round-trips last-good writes and tolerates corrupt files", () => {
    const dataDir = join(root, "retention-d")
    writeLastGood(dataDir, "codex", true, [{ slug: "gpt-x", name: "GPT X", optionDescriptors: [] }])
    expect(readLastGood(dataDir, "codex", true)?.map((m) => m.slug)).toEqual(["gpt-x"])
    expect(readLastGood(dataDir, "codex", false)).toBeUndefined()
    const file = join(dataDir, "model-catalog", "last-good", "codex.json")
    writeFileSync(file, "{broken")
    expect(readLastGood(dataDir, "codex", true)).toBeUndefined()
  })
})
