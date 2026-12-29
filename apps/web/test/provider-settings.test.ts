import type { ProviderSettings } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import {
  createProviderSettingsStore,
  type ProviderSettingsBridge,
  type ProviderSettingsOutcome,
  readProviderSettingsBridge,
  withCustomModels,
  withEnabled,
  withEnvironment,
  withText,
} from "../src/settings/provider-settings"

const BASE: ProviderSettings = {
  version: 1,
  providers: { claude: { binaryPath: "/old/claude", launchArgs: "--x" } },
}

function fakeBridge(initial: ProviderSettings = BASE): {
  readonly bridge: ProviderSettingsBridge
  readonly sent: ProviderSettings[]
  readonly control: { refusal: string | undefined }
} {
  const sent: ProviderSettings[] = []
  const control: { refusal: string | undefined } = { refusal: undefined }
  const bridge: ProviderSettingsBridge = {
    get: async (): Promise<ProviderSettingsOutcome> => ({ ok: true, settings: initial }),
    set: async (settings): Promise<ProviderSettingsOutcome> => {
      sent.push(settings)
      return control.refusal === undefined
        ? { ok: true, settings }
        : { ok: false, refusal: { code: "malformed_request", message: control.refusal } }
    },
  }
  return { bridge, sent, control }
}

describe("provider settings edits", () => {
  it("removes a text field when it is emptied", () => {
    const next = withText(BASE, "claude", "binaryPath", "   ")
    expect(next.providers.claude).toEqual({ launchArgs: "--x" })
  })

  it("sets a trimmed text field without touching the others", () => {
    const next = withText(BASE, "claude", "homePath", "  /home/me/.claude ")
    expect(next.providers.claude).toEqual({
      binaryPath: "/old/claude",
      launchArgs: "--x",
      homePath: "/home/me/.claude",
    })
  })

  it("sets enabled, environment and custom models, dropping empty lists", () => {
    const enabled = withEnabled(BASE, "codex", false)
    expect(enabled.providers.codex).toEqual({ enabled: false })
    const env = withEnvironment(BASE, "claude", [{ name: "A", sensitive: false, value: "1" }])
    expect(env.providers.claude?.environment).toEqual([{ name: "A", sensitive: false, value: "1" }])
    expect(withEnvironment(env, "claude", []).providers.claude?.environment).toBeUndefined()
    const models = withCustomModels(BASE, "claude", [{ slug: "m", name: "M" }])
    expect(models.providers.claude?.customModels).toEqual([{ slug: "m", name: "M" }])
    expect(withCustomModels(models, "claude", []).providers.claude?.customModels).toBeUndefined()
  })
})

describe("readProviderSettingsBridge", () => {
  it("reads the two bridge functions and nothing else", async () => {
    const calls: unknown[][] = []
    const bridge = readProviderSettingsBridge({
      getProviderSettings: async () => ({ ok: true, settings: BASE }),
      setProviderSettings: async (...args: unknown[]) => {
        calls.push(args)
        return { ok: true, settings: BASE }
      },
    })
    await expect(bridge?.get()).resolves.toEqual({ ok: true, settings: BASE })
    await bridge?.set(BASE)
    expect(calls).toEqual([[BASE]])
  })

  it("is undefined without a bridge and refuses unreadable answers", async () => {
    expect(readProviderSettingsBridge(undefined)).toBeUndefined()
    expect(readProviderSettingsBridge({ getProviderSettings: async () => ({}) })).toBeUndefined()
    const bridge = readProviderSettingsBridge({
      getProviderSettings: async () => "nope",
      setProviderSettings: async () => undefined,
    })
    await expect(bridge?.get()).resolves.toMatchObject({ ok: false })
  })
})

describe("the provider settings store", () => {
  it("loads the settings", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await store.load()
    expect(store.getSnapshot()).toEqual({ settings: BASE, loading: false, error: undefined })
  })

  it("saves a field change through the bridge and keeps the answer", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await store.load()
    await expect(store.update((s) => withText(s, "claude", "binaryPath", "/new"))).resolves.toBe(
      true,
    )
    expect(fake.sent).toHaveLength(1)
    expect(fake.sent[0]?.providers.claude?.binaryPath).toBe("/new")
    expect(store.getSnapshot().settings?.providers.claude?.binaryPath).toBe("/new")
  })

  it("sends a field removed when it is emptied", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await store.load()
    await store.update((s) => withText(s, "claude", "binaryPath", ""))
    expect(fake.sent[0]?.providers.claude).toEqual({ launchArgs: "--x" })
  })

  it("shows the refusal as given and keeps the stored settings", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await store.load()
    fake.control.refusal = "settings.providers.claude.binaryPath must be a string"
    await expect(store.update((s) => withText(s, "claude", "binaryPath", "/bad"))).resolves.toBe(
      false,
    )
    expect(store.getSnapshot().error).toBe("settings.providers.claude.binaryPath must be a string")
    expect(store.getSnapshot().settings).toEqual(BASE)
    fake.control.refusal = undefined
    await store.update((s) => withText(s, "claude", "binaryPath", "/good"))
    expect(store.getSnapshot().error).toBeUndefined()
  })

  it("does not call the bridge when nothing changed", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await store.load()
    await expect(
      store.update((s) => withText(s, "claude", "binaryPath", "/old/claude")),
    ).resolves.toBe(true)
    expect(fake.sent).toHaveLength(0)
  })

  it("refuses to save before the settings were loaded", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await expect(store.update((s) => withEnabled(s, "claude", false))).resolves.toBe(false)
    expect(fake.sent).toHaveLength(0)
    expect(store.getSnapshot().error).toBeDefined()
  })

  it("reports a missing bridge", async () => {
    const store = createProviderSettingsStore(undefined)
    await store.load()
    expect(store.getSnapshot().error).toBeDefined()
    await expect(store.update((s) => s)).resolves.toBe(false)
  })

  it("applies concurrent updates in order", async () => {
    const fake = fakeBridge()
    const store = createProviderSettingsStore(fake.bridge)
    await store.load()
    await Promise.all([
      store.update((s) => withText(s, "claude", "homePath", "/h")),
      store.update((s) => withEnabled(s, "claude", false)),
    ])
    expect(store.getSnapshot().settings?.providers.claude).toMatchObject({
      homePath: "/h",
      enabled: false,
    })
  })
})
