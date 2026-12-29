import type { ProviderModel, ProviderStatus } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  alternativeModel,
  badgeTextColor,
  type ChatSelection,
  createModelSelectionStore,
  favoriteKey,
  favoriteKeyFor,
  globalPickerKey,
  initialTab,
  instanceBadge,
  instanceLocked,
  NO_PROVIDER_MESSAGE,
  nextProvider,
  PROVIDER_SWITCH_LOCKED_REASON,
  PROVIDER_SWITCH_WARNING,
  pickerKeyAction,
  pickerSections,
  pickerTabs,
  providerSwitchAllowed,
  resolveSelection,
  searchKeyAction,
  searchModels,
  selectModel,
  threadSwitchLock,
  unavailableModelText,
  visibleModels,
} from "../src/chat/model-picker"
import { RuntimeModePanel } from "../src/chat/model-picker-footer"
import { starEventHandlers } from "../src/chat/model-picker-list"
import { ModelPickerPanel, ModelTrigger } from "../src/chat/model-picker-view"

const EFFORT: ProviderModel["optionDescriptors"][number] = {
  type: "select",
  id: "effort",
  label: "Reasoning",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra High" },
    { id: "max", label: "Max" },
    { id: "ultrathink", label: "Ultrathink" },
  ],
  promptInjectedValues: ["ultrathink"],
}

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
    checkedAt: "2026-12-05T00:00:00Z",
    ...overrides,
  }
}

const CLAUDE = provider({
  id: "claude",
  models: [
    {
      slug: "claude-fable-5-2",
      name: "Claude Fable 5.2",
      optionDescriptors: [EFFORT, { type: "boolean", id: "fastMode", label: "Fast Mode" }],
    },
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      optionDescriptors: [EFFORT, { type: "boolean", id: "fastMode", label: "Fast Mode" }],
    },
    { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", optionDescriptors: [EFFORT] },
  ],
})

const CODEX = provider({
  id: "codex",
  models: [
    { slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", optionDescriptors: [] },
    { slug: "gpt-6-luna", name: "GPT-6 Luna", optionDescriptors: [] },
  ],
})

const CODEX_MISSING = provider({
  id: "codex",
  installed: false,
  status: "error",
  auth: "unknown",
  version: null,
  models: [],
})
const CLAUDE_LOGGED_OUT = provider({ ...CLAUDE, status: "error", auth: "unauthenticated" })

const OPUS_HIGH: ChatSelection = {
  providerId: "claude",
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "high" }],
  runtimeMode: "full-access",
  interactionMode: "default",
}

function threadInstanceLock(
  hasMessages: boolean,
  selection: ChatSelection | null,
  providers: readonly ProviderStatus[],
) {
  return threadSwitchLock({
    hasMessages,
    selection,
    providers,
    sessionSupportsSwitching: false,
    ...(selection === null
      ? {}
      : {
          originProviderId: selection.providerId,
          originInstanceId: selection.instanceId ?? selection.providerId,
        }),
  })
}

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key)
    },
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
}

beforeEach(() => vi.stubGlobal("navigator", { platform: "Win32" }))
afterEach(() => vi.unstubAllGlobals())

describe("pickerTabs", () => {
  it("are Favoritos plus the returned providers", () => {
    expect(pickerTabs([CLAUDE, CODEX], null).map((tab) => [tab.id, tab.label])).toEqual([
      ["fav", "Favoritos"],
      ["claude", "Claude"],
      ["codex", "Codex"],
    ])
  })

  it("dim a broken provider and disable a missing one, with the T3 tooltips", () => {
    const broken = provider({
      ...CLAUDE,
      status: "error",
      message: "Claude Agent CLI is installed but failed to run. Timed out while running command.",
    })
    const tabs = pickerTabs([broken, CODEX_MISSING], null)
    expect(tabs.map((tab) => [tab.id, tab.disabled, tab.dimmed, tab.tooltip])).toEqual([
      ["fav", false, false, "Favoritos"],
      [
        "claude",
        false,
        true,
        "Claude: No disponible. Claude Agent CLI is installed but failed to run. Timed out while running command.",
      ],
      ["codex", true, true, "Codex: No disponible. No instalado"],
    ])
    expect(pickerTabs([CLAUDE_LOGGED_OUT], null)[1]?.tooltip).toBe(
      "Claude: No disponible. Sin sesión iniciada",
    )
    expect(pickerTabs([provider({ ...CLAUDE, enabled: false })], null)[1]).toMatchObject({
      disabled: true,
      tooltip: "Claude: Desactivado en ajustes",
    })
  })

  it("keep a warning provider usable with a Limitado tooltip", () => {
    const [, claude] = pickerTabs(
      [provider({ ...CLAUDE, status: "warning", message: "Cuota baja" })],
      null,
    )
    expect(claude).toMatchObject({
      disabled: false,
      dimmed: false,
      tooltip: "Claude: Limitado. Cuota baja",
      notice: "Limitado. Cuota baja",
    })
  })

  it("keeps the other providers reachable but locked in a thread with messages and no switching", () => {
    const lock = threadSwitchLock({
      hasMessages: true,
      selection: { ...OPUS_HIGH, providerId: "codex" },
      providers: [CLAUDE, CODEX],
      sessionSupportsSwitching: false,
      originProviderId: "codex",
      originInstanceId: "codex",
    })
    expect(lock).toMatchObject({ providerId: "codex", instanceId: "codex", switchAllowed: false })
    expect(
      threadInstanceLock(true, { ...OPUS_HIGH, providerId: "codex" }, [CLAUDE, CODEX]),
    ).toMatchObject({
      providerId: "codex",
      instanceId: "codex",
    })
    expect(threadInstanceLock(false, OPUS_HIGH, [CLAUDE, CODEX])).toBeNull()
    expect(threadInstanceLock(true, null, [CLAUDE, CODEX])).toBeNull()
    const tabs = pickerTabs([CLAUDE, CODEX], lock)
    expect(tabs.map((tab) => tab.id)).toEqual(["fav", "claude", "codex"])
    expect(tabs.find((tab) => tab.id === "claude")).toMatchObject({
      disabled: false,
      tooltip: `Claude: ${PROVIDER_SWITCH_LOCKED_REASON}`,
    })
    expect(PROVIDER_SWITCH_LOCKED_REASON).toBe(
      "Este hilo no admite cambiar de proveedor una vez iniciado. Empieza un hilo nuevo para usar este modelo.",
    )
    expect(tabs.find((tab) => tab.id === "codex")?.disabled).toBe(false)
    const models = visibleModels([CLAUDE, CODEX], "claude", "", lock, NO_FAVORITES)
    expect(models.length).toBeGreaterThan(0)
    expect(
      models.every(
        (model) =>
          model.disabled === true &&
          model.locked === true &&
          model.lockedReason === PROVIDER_SWITCH_LOCKED_REASON,
      ),
    ).toBe(true)
  })
})

const NO_FAVORITES: ReadonlySet<string> = new Set()
const OPUS_LUNA: ReadonlySet<string> = new Set(["codex:gpt-6-luna", "claude:claude-opus-5-5"])

function slugs(models: readonly { readonly slug: string }[]): string[] {
  return models.map((model) => model.slug)
}

describe("provider switching lock", () => {
  it("carries the exact warning texts", () => {
    expect(PROVIDER_SWITCH_WARNING).toEqual({
      title: "Empieza un chat nuevo para cambiar de proveedor",
      description: "Este hilo no admite cambiar de proveedor una vez iniciado.",
    })
  })

  it("unlocks every provider when the live session declares switching", () => {
    const lock = threadSwitchLock({
      hasMessages: true,
      selection: OPUS_HIGH,
      providers: [CLAUDE, CODEX],
      sessionSupportsSwitching: true,
      originProviderId: "claude",
      originInstanceId: "claude",
    })
    expect(lock?.switchAllowed).toBe(true)
    const tabs = pickerTabs([CLAUDE, CODEX], lock)
    expect(tabs.find((tab) => tab.id === "codex")).toMatchObject({
      disabled: false,
      tooltip: "Codex",
      dimmed: false,
    })
    const models = visibleModels([CLAUDE, CODEX], "codex", "", lock, NO_FAVORITES)
    expect(models.length).toBeGreaterThan(0)
    expect(models.every((model) => model.disabled !== true && model.locked !== true)).toBe(true)
    expect(slugs(visibleModels([CLAUDE, CODEX], "fav", "", lock, OPUS_LUNA))).toEqual(
      expect.arrayContaining(["gpt-6-luna"]),
    )
  })

  it("keeps capability unknown without a declaration, and always admits empty threads", () => {
    const base = {
      hasMessages: true,
      selection: OPUS_HIGH,
      providers: [CLAUDE, CODEX],
    }
    expect(providerSwitchAllowed({ ...base, hasMessages: false })).toBe(true)
    expect(providerSwitchAllowed(base)).toBeUndefined()
    expect(providerSwitchAllowed({ ...base, sessionSupportsSwitching: false })).toBe(false)
    expect(providerSwitchAllowed({ ...base, sessionSupportsSwitching: true })).toBe(true)
  })

  it("builds no lock when the run origin is unknown, instead of deriving it from the draft", () => {
    expect(
      threadSwitchLock({
        hasMessages: true,
        selection: OPUS_HIGH,
        providers: [CLAUDE, CODEX],
      }),
    ).toBeNull()
  })

  it("locks by continuation key alone, since the key already carries the driver", () => {
    const lock = threadSwitchLock({
      hasMessages: true,
      selection: OPUS_HIGH,
      providers: [CLAUDE, CODEX],
      sessionSupportsSwitching: false,
      originProviderId: "claude",
      originInstanceId: "claude",
    })
    expect(lock?.continuationKey).toBe(CLAUDE.continuationKey)
    const sameKeyForeign = provider({ ...CODEX, continuationKey: CLAUDE.continuationKey })
    expect(instanceLocked(lock, sameKeyForeign)).toBe(false)
    expect(instanceLocked(lock, CLAUDE)).toBe(false)
    expect(instanceLocked(lock, CODEX)).toBe(true)
  })

  it("leaves same-driver instances with the same continuation key unlocked without capability", () => {
    const providers = [CLAUDE, CLAUDE_SAME_HOME, CLAUDE_PERSONAL]
    const lock = threadInstanceLock(true, OPUS_HIGH, providers)
    expect(lock?.switchAllowed).toBe(false)
    expect(instanceLocked(lock, CLAUDE_SAME_HOME)).toBe(false)
    expect(instanceLocked(lock, CLAUDE)).toBe(false)
    expect(instanceLocked(lock, CLAUDE_PERSONAL)).toBe(true)
    expect(instanceLocked(lock, CODEX)).toBe(true)
  })

  it("renders the locked reason and the warning block only when a blocked pick is attempted", () => {
    const blocked = renderPanel({
      lock: threadInstanceLock(true, OPUS_HIGH, [CLAUDE, CODEX]),
      tab: "codex",
    })
    expect(blocked).toContain(PROVIDER_SWITCH_LOCKED_REASON)
    expect(blocked).not.toContain("provider-switch-warning")
    const warned = renderPanel({
      lock: threadInstanceLock(true, OPUS_HIGH, [CLAUDE, CODEX]),
      tab: "codex",
      switchWarning: PROVIDER_SWITCH_WARNING,
    })
    expect(warned).toContain('data-slot-name="provider-switch-warning"')
    expect(warned).toContain("Empieza un chat nuevo para cambiar de proveedor")
    expect(warned).toContain("Este hilo no admite cambiar de proveedor una vez iniciado.")
    const capable = renderPanel({
      lock: threadSwitchLock({
        hasMessages: true,
        selection: OPUS_HIGH,
        providers: [CLAUDE, CODEX],
        sessionSupportsSwitching: true,
        originProviderId: "claude",
        originInstanceId: "claude",
      }),
      tab: "codex",
    })
    expect(capable).not.toContain(PROVIDER_SWITCH_LOCKED_REASON)
    expect(capable).toContain("GPT-6.1 Sol")
  })
})

describe("favoriteKey", () => {
  it("is provider:model", () => {
    expect(favoriteKey("claude", "claude-opus-5-5")).toBe("claude:claude-opus-5-5")
  })
})

describe("visibleModels", () => {
  it("lists a provider's models on its tab in catalog order without favorites", () => {
    expect(slugs(visibleModels([CLAUDE, CODEX], "codex", "", null, NO_FAVORITES))).toEqual([
      "gpt-6.1-sol",
      "gpt-6-luna",
    ])
  })

  it("puts favorites first on a provider tab and keeps the catalog order otherwise", () => {
    expect(slugs(visibleModels([CLAUDE, CODEX], "codex", "", null, OPUS_LUNA))).toEqual([
      "gpt-6-luna",
      "gpt-6.1-sol",
    ])
    expect(slugs(visibleModels([CLAUDE, CODEX], "claude", "", null, OPUS_LUNA))).toEqual([
      "claude-opus-5-5",
      "claude-fable-5-2",
      "claude-sonnet-5-5",
    ])
  })

  it("lists exactly the favorites on Favoritos, by provider order", () => {
    expect(slugs(visibleModels([CLAUDE, CODEX], "fav", "", null, OPUS_LUNA))).toEqual([
      "claude-opus-5-5",
      "gpt-6-luna",
    ])
    expect(visibleModels([CLAUDE, CODEX], "fav", "", null, NO_FAVORITES)).toEqual([])
  })

  it("never lists models of a disabled or locked provider", () => {
    const lockClaude = threadInstanceLock(true, OPUS_HIGH, [CLAUDE, CODEX])
    expect(slugs(visibleModels([CLAUDE, CODEX_MISSING], "fav", "", null, OPUS_LUNA))).toEqual([
      "claude-opus-5-5",
    ])
    expect(slugs(visibleModels([CLAUDE, CODEX], "fav", "", lockClaude, OPUS_LUNA))).toEqual([
      "claude-opus-5-5",
    ])
    expect(visibleModels([CLAUDE, CODEX], "fav", "gpt", lockClaude, NO_FAVORITES)).toEqual([])
  })

  it("searches across every eligible provider regardless of the tab", () => {
    expect(slugs(visibleModels([CLAUDE, CODEX], "fav", "luna", null, NO_FAVORITES))).toEqual([
      "gpt-6-luna",
    ])
    expect(slugs(visibleModels([CLAUDE, CODEX], "codex", "SONNET-5", null, NO_FAVORITES))).toEqual([
      "claude-sonnet-5-5",
    ])
  })
})

describe("searchModels", () => {
  it("matches tokens over name, short name, provider and slug", () => {
    expect(slugs(searchModels([CLAUDE, CODEX], "gpt sol", NO_FAVORITES))).toEqual(["gpt-6.1-sol"])
    expect(slugs(searchModels([CLAUDE, CODEX], "opus", NO_FAVORITES))).toEqual(["claude-opus-5-5"])
    expect(slugs(searchModels([CLAUDE, CODEX], "codex", NO_FAVORITES))).toEqual([
      "gpt-6.1-sol",
      "gpt-6-luna",
    ])
    expect(searchModels([CLAUDE, CODEX], "zzz", NO_FAVORITES)).toEqual([])
    expect(searchModels([CLAUDE, CODEX], "gpt zzz", NO_FAVORITES)).toEqual([])
  })

  it("ranks an exact name match first, then prefix before contains", () => {
    const sol = provider({
      id: "codex",
      models: [
        { slug: "gpt-sol-max", name: "GPT Sol Max", optionDescriptors: [] },
        { slug: "console", name: "Console", optionDescriptors: [] },
        { slug: "sol", name: "Sol", optionDescriptors: [] },
        { slug: "solar", name: "Solar", optionDescriptors: [] },
      ],
    })
    expect(slugs(searchModels([sol], "sol", NO_FAVORITES))).toEqual([
      "sol",
      "solar",
      "gpt-sol-max",
      "console",
    ])
  })

  it("matches fuzzily only with three or more letters", () => {
    expect(slugs(searchModels([CLAUDE, CODEX], "gpsl", NO_FAVORITES))).toEqual(["gpt-6.1-sol"])
    expect(searchModels([CLAUDE, CODEX], "gs", NO_FAVORITES)).toEqual([])
  })

  it("gives favorites a bonus and keeps the original order on ties", () => {
    expect(slugs(searchModels([CLAUDE, CODEX], "gpt", NO_FAVORITES))).toEqual([
      "gpt-6.1-sol",
      "gpt-6-luna",
    ])
    expect(slugs(searchModels([CLAUDE, CODEX], "gpt", OPUS_LUNA))).toEqual([
      "gpt-6-luna",
      "gpt-6.1-sol",
    ])
  })
})

describe("initialTab", () => {
  it("opens on Favoritos when an eligible favorite exists", () => {
    expect(initialTab([CLAUDE, CODEX], "claude", null, OPUS_LUNA)).toBe("fav")
  })

  it("opens on the selected provider without eligible favorites", () => {
    const lockClaude = threadInstanceLock(true, OPUS_HIGH, [CLAUDE, CODEX])
    expect(initialTab([CLAUDE, CODEX], "codex", null, NO_FAVORITES)).toBe("codex")
    expect(initialTab([CLAUDE, CODEX_MISSING], "claude", null, new Set(["codex:gpt-6-luna"]))).toBe(
      "claude",
    )
    expect(initialTab([CLAUDE, CODEX], "claude", lockClaude, new Set(["codex:gpt-6-luna"]))).toBe(
      "claude",
    )
  })
})

describe("nextProvider", () => {
  const tabs = pickerTabs([CLAUDE, CODEX], null)

  it("cycles through Favoritos and the providers in rail order", () => {
    expect(nextProvider(tabs, "fav", 1)).toBe("claude")
    expect(nextProvider(tabs, "claude", 1)).toBe("codex")
    expect(nextProvider(tabs, "codex", 1)).toBe("fav")
    expect(nextProvider(tabs, "fav", -1)).toBe("codex")
    expect(nextProvider(tabs, "claude", -1)).toBe("fav")
  })

  it("skips disabled tabs", () => {
    const missing = pickerTabs([CLAUDE, CODEX_MISSING], null)
    expect(nextProvider(missing, "claude", 1)).toBe("fav")
    expect(nextProvider(missing, "fav", -1)).toBe("claude")
    const locked = pickerTabs([CLAUDE, CODEX], threadInstanceLock(true, OPUS_HIGH, [CLAUDE, CODEX]))
    expect(nextProvider(locked, "claude", 1)).toBe("codex")
  })
})

function keyEvent(
  key: string,
  extra: Partial<{
    ctrlKey: boolean
    metaKey: boolean
    shiftKey: boolean
    repeat: boolean
  }> = {},
): { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; repeat: boolean } {
  return { key, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, ...extra }
}

describe("pickerKeyAction", () => {
  const visible = visibleModels([CLAUDE, CODEX], "claude", "", null, NO_FAVORITES)

  it("picks the visible models with Ctrl or Cmd plus 1…9", () => {
    expect(pickerKeyAction(keyEvent("2", { ctrlKey: true }), visible)).toEqual({
      kind: "model",
      provider: "claude",
      slug: "claude-opus-5-5",
    })
    expect(pickerKeyAction(keyEvent("3", { metaKey: true }), visible)).toMatchObject({
      slug: "claude-sonnet-5-5",
    })
    const many = Array.from({ length: 10 }, (_, index) => ({
      provider: "claude" as const,
      instanceId: "claude",
      instanceName: "Claude",
      slug: `m${String(index + 1)}`,
      name: `M${String(index + 1)}`,
    }))
    expect(pickerKeyAction(keyEvent("9", { ctrlKey: true }), many)).toMatchObject({ slug: "m9" })
    expect(pickerKeyAction(keyEvent("4", { ctrlKey: true }), visible)).toBeNull()
    expect(pickerKeyAction(keyEvent("1"), visible)).toBeNull()
    expect(pickerKeyAction(keyEvent("1", { ctrlKey: true, shiftKey: true }), visible)).toBeNull()
  })

  it("cycles providers with Ctrl or Cmd plus Shift plus the vertical arrows", () => {
    expect(
      pickerKeyAction(keyEvent("ArrowDown", { ctrlKey: true, shiftKey: true }), visible),
    ).toEqual({ kind: "provider", direction: 1 })
    expect(
      pickerKeyAction(keyEvent("ArrowUp", { metaKey: true, shiftKey: true }), visible),
    ).toEqual({ kind: "provider", direction: -1 })
    expect(pickerKeyAction(keyEvent("ArrowUp", { ctrlKey: true }), visible)).toBeNull()
  })

  it("closes on Escape and ignores repeated keys", () => {
    expect(pickerKeyAction(keyEvent("Escape"), visible)).toEqual({ kind: "close" })
    expect(pickerKeyAction(keyEvent("2", { ctrlKey: true, repeat: true }), visible)).toBeNull()
    expect(
      pickerKeyAction(
        keyEvent("ArrowDown", { ctrlKey: true, shiftKey: true, repeat: true }),
        visible,
      ),
    ).toBeNull()
  })
})

describe("globalPickerKey", () => {
  it("maps Ctrl or Cmd plus Shift plus M, E and A", () => {
    expect(globalPickerKey(keyEvent("M", { ctrlKey: true, shiftKey: true }))).toBe("toggle")
    expect(globalPickerKey(keyEvent("m", { metaKey: true, shiftKey: true }))).toBe("toggle")
    expect(globalPickerKey(keyEvent("E", { ctrlKey: true, shiftKey: true }))).toBe("effort")
    expect(globalPickerKey(keyEvent("A", { ctrlKey: true, shiftKey: true }))).toBe("permissions")
  })

  it("ignores missing modifiers, other keys and repeats", () => {
    expect(globalPickerKey(keyEvent("m", { ctrlKey: true }))).toBeNull()
    expect(globalPickerKey(keyEvent("M", { shiftKey: true }))).toBeNull()
    expect(globalPickerKey(keyEvent("X", { ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(
      globalPickerKey(keyEvent("M", { ctrlKey: true, shiftKey: true, repeat: true })),
    ).toBeNull()
  })
})

describe("searchKeyAction", () => {
  const at = (key: string, value: string, start: number, end: number, shiftKey = false) => ({
    key,
    shiftKey,
    value,
    selectionStart: start,
    selectionEnd: end,
  })

  it("moves to the rail with ArrowLeft on an empty field or Shift+Tab", () => {
    expect(searchKeyAction(at("ArrowLeft", "", 0, 0))).toBe("rail")
    expect(searchKeyAction(at("ArrowLeft", "op", 0, 0))).toBeNull()
    expect(searchKeyAction(at("Tab", "op", 2, 2, true))).toBe("rail")
    expect(searchKeyAction(at("Tab", "op", 2, 2))).toBeNull()
  })

  it("picks the highlighted model with ArrowRight at the end of the text", () => {
    expect(searchKeyAction(at("ArrowRight", "op", 2, 2))).toBe("effort")
    expect(searchKeyAction(at("ArrowRight", "", 0, 0))).toBe("effort")
    expect(searchKeyAction(at("ArrowRight", "op", 1, 1))).toBeNull()
    expect(searchKeyAction(at("ArrowRight", "op", 0, 2))).toBeNull()
  })
})

describe("starEventHandlers", () => {
  function fakeEvent(): {
    stopPropagation: () => void
    preventDefault: () => void
    calls: string[]
  } {
    const calls: string[] = []
    return {
      calls,
      stopPropagation: () => calls.push("stop"),
      preventDefault: () => calls.push("prevent"),
    }
  }

  it("toggles on click and never lets the click or the press reach the row", () => {
    let toggled = 0
    const handlers = starEventHandlers(() => {
      toggled += 1
    })
    const down = fakeEvent()
    handlers.onPointerDown(down)
    expect(down.calls).toEqual(["stop", "prevent"])
    expect(toggled).toBe(0)
    const click = fakeEvent()
    handlers.onClick(click)
    expect(click.calls).toEqual(["stop", "prevent"])
    expect(toggled).toBe(1)
  })
})

describe("resolveSelection", () => {
  it("falls back to the provider default when the saved model no longer exists", () => {
    const saved = { ...OPUS_HIGH, model: "claude-opus-4" }
    expect(resolveSelection(saved, [CLAUDE, CODEX])).toMatchObject({
      providerId: "claude",
      model: "claude-opus-5-5",
    })
  })

  it("keeps a chosen model, or the one its conversation saved, when it is not available", () => {
    const saved = { ...OPUS_HIGH, model: "claude-opus-4" }
    expect(resolveSelection({ ...saved, chosen: true }, [CLAUDE])).toMatchObject({
      model: "claude-opus-4",
      options: saved.options,
      chosen: true,
    })
    const owned = resolveSelection(saved, [CLAUDE], true)
    expect(owned?.model).toBe("claude-opus-4")
    expect(owned?.chosen).toBeUndefined()
  })

  it("starts Codex on the default the account reports", () => {
    const go = provider({
      ...CODEX,
      models: CODEX.models.map((model) =>
        model.slug === "gpt-6-luna" ? { ...model, isDefault: true } : model,
      ),
    })
    expect(resolveSelection(undefined, [go])?.model).toBe("gpt-6-luna")
  })

  it("falls back to the first ready provider when the saved one is unavailable", () => {
    expect(resolveSelection(OPUS_HIGH, [CLAUDE_LOGGED_OUT, CODEX])).toMatchObject({
      providerId: "codex",
      model: "gpt-6.1-sol",
      options: [],
      runtimeMode: "full-access",
      interactionMode: "default",
    })
  })

  it("starts a new thread on the first ready provider in full access", () => {
    expect(resolveSelection(undefined, [CLAUDE, CODEX])).toEqual({
      providerId: "claude",
      continuationKey: CLAUDE.continuationKey,
      model: "claude-opus-5-5",
      options: [],
      runtimeMode: "full-access",
      interactionMode: "default",
    })
  })

  it("resolves an unsupported runtime mode to the first supported one", () => {
    const strict = provider({ ...CLAUDE, supportedRuntimeModes: ["approval-required"] })
    expect(resolveSelection(OPUS_HIGH, [strict])?.runtimeMode).toBe("approval-required")
  })

  it("always resolves the default interaction mode, now that the Plan chip is gone", () => {
    expect(
      resolveSelection({ ...OPUS_HIGH, interactionMode: "plan" }, [CLAUDE])?.interactionMode,
    ).toBe("default")
  })

  it("lets the user send with an unverified provider when none is ready", () => {
    const unverified = provider({ ...CLAUDE, status: "warning", auth: "unknown" })
    expect(resolveSelection(undefined, [unverified])?.providerId).toBe("claude")
    expect(resolveSelection(undefined, [unverified, CODEX])?.providerId).toBe("codex")
    expect(resolveSelection(OPUS_HIGH, [unverified, CODEX])?.providerId).toBe("claude")
  })

  it("leaves no selection when no provider is ready", () => {
    expect(resolveSelection(OPUS_HIGH, [CLAUDE_LOGGED_OUT, CODEX_MISSING])).toBeNull()
    expect(resolveSelection(undefined, [])).toBeNull()
    expect(NO_PROVIDER_MESSAGE).toBe(
      "No hay ningún proveedor listo: instala Claude o Codex e inicia sesión para enviar.",
    )
  })
})

describe("unavailable model", () => {
  const sol: ChatSelection = { ...OPUS_HIGH, providerId: "codex", model: "gpt-6.1-sol" }
  const go = provider({
    id: "codex",
    models: [{ slug: "gpt-6-luna", name: "GPT-6 Luna", isDefault: true, optionDescriptors: [] }],
  })

  it("names the model and offers one the provider lists", () => {
    expect(unavailableModelText(sol, [go])).toBe(
      "El modelo «gpt-6.1-sol» no está entre los disponibles en Codex.",
    )
    expect(alternativeModel(sol, [go])?.slug).toBe("gpt-6-luna")
  })

  it("stays silent for a listed model and offers another one than the current", () => {
    expect(unavailableModelText(sol, [CODEX])).toBeUndefined()
    expect(alternativeModel(sol, [CODEX])?.slug).toBe("gpt-6-luna")
    expect(alternativeModel({ ...sol, model: "gpt-6-luna" }, [go])).toBeUndefined()
  })
})

describe("selectModel", () => {
  it("marks the model as chosen by the person", () => {
    expect(selectModel(OPUS_HIGH, [CODEX], "codex", "gpt-6-luna").chosen).toBe(true)
  })

  it("keeps the options the new model still offers and drops the rest", () => {
    const fast = { ...OPUS_HIGH, options: [...OPUS_HIGH.options, { id: "fastMode", value: true }] }
    expect(selectModel(fast, [CLAUDE, CODEX], "claude", "claude-sonnet-5-5").options).toEqual([
      { id: "effort", value: "high" },
    ])
    expect(selectModel(fast, [CLAUDE, CODEX], "codex", "gpt-6-luna")).toMatchObject({
      providerId: "codex",
      model: "gpt-6-luna",
      options: [],
    })
  })
})

describe("model selection store", () => {
  it("keeps one selection per thread and the last one for new threads, across reloads", () => {
    const storage = memoryStorage()
    const store = createModelSelectionStore(storage)
    store.save("thread-1", OPUS_HIGH)
    const plan = { ...OPUS_HIGH, interactionMode: "plan" as const }
    store.save("thread-2", plan)
    const reloaded = createModelSelectionStore(storage)
    expect(reloaded.forThread("thread-1")).toEqual(OPUS_HIGH)
    expect(reloaded.forThread("new-thread")).toEqual(plan)
    expect(reloaded.owns("thread-1")).toBe(true)
    expect(reloaded.owns("new-thread")).toBe(false)
  })

  it("lives in memory when storage fails", () => {
    const broken = {
      ...memoryStorage(),
      getItem: () => {
        throw new Error("denied")
      },
      setItem: () => {
        throw new Error("denied")
      },
    }
    const store = createModelSelectionStore(broken)
    store.save("thread-1", OPUS_HIGH)
    expect(store.forThread("thread-1")).toEqual(OPUS_HIGH)
  })
})

function renderPanel(overrides: Partial<Parameters<typeof ModelPickerPanel>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(ModelPickerPanel, {
      providers: [CLAUDE, CODEX],
      selection: OPUS_HIGH,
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

const AGENT: ProviderModel["optionDescriptors"][number] = {
  type: "select",
  id: "agent",
  label: "Agent",
  options: [
    { id: "build", label: "Build", isDefault: true },
    { id: "plan", label: "Plan" },
  ],
}

const RICH = provider({
  id: "claude",
  models: [
    {
      slug: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      optionDescriptors: [
        EFFORT,
        AGENT,
        { type: "boolean", id: "thinking", label: "Thinking" },
        { type: "boolean", id: "fastMode", label: "Fast Mode" },
        { type: "boolean", id: "ultracode", label: "Ultracode" },
      ],
    },
  ],
})

function between(html: string, slot: string): string {
  const start = html.indexOf(`data-slot-name="${slot}"`)
  expect(start).toBeGreaterThan(-1)
  const open = html.lastIndexOf("<div", start)
  let depth = 0
  for (const match of html.slice(open).matchAll(/<(\/?)div\b/g)) {
    depth += match[1] === "/" ? -1 : 1
    if (depth === 0) return html.slice(open, open + (match.index ?? 0))
  }
  throw new Error(`unclosed ${slot}`)
}

describe("ModelPickerPanel", () => {
  it("is a docked popover of fixed height with list, effort column and footer", () => {
    const html = renderPanel()
    expect(between(html, "model-picker")).toMatch(/class="[^"]*\bh-\[346px\]/)
    expect(html).toContain('data-slot-name="model-list"')
    expect(between(html, "effort-column")).toMatch(/class="[^"]*\bw-48\b/)
    expect(html).toContain('data-slot-name="picker-footer"')
    expect(html).not.toContain("Ctrl + 1–4")
  })

  it("lists the five effort levels as radios with Medio marked Predeterminado", () => {
    const column = between(renderPanel(), "effort-column")
    expect(column).toContain(">Esfuerzo<")
    expect(column).toContain(">Opus 5.5<")
    expect(column.match(/role="radio"/g)?.length).toBe(5)
    for (const label of ["Bajo", "Medio", "Alto", "Muy alto", "Máximo"]) {
      expect(column).toContain(`>${label}<`)
    }
    expect(column).not.toContain("Ultracode")
    expect(column).not.toContain("Ultrathink")
    expect(column).toMatch(/aria-checked="true"[^>]*>(?:(?!role="radio").)*>Alto</)
    expect(column).toMatch(/>Medio<(?:(?!role="radio").)*Predeterminado/)
    expect(column).not.toContain("Modo rápido")
    expect(column).not.toContain('role="switch"')
  })

  it("keeps the column with Sin niveles de esfuerzo for a model without descriptors", () => {
    const html = renderPanel({
      selection: { ...OPUS_HIGH, providerId: "codex", model: "gpt-6.1-sol", options: [] },
      tab: "codex",
    })
    const column = between(html, "effort-column")
    expect(column).toContain("Sin niveles de esfuerzo")
    expect(column).toMatch(/class="[^"]*\bw-48\b/)
  })

  it("renders other selects as menu rows, other booleans as switches, speed and ultracode in the footer", () => {
    const html = renderPanel({ providers: [RICH] })
    const column = between(html, "effort-column")
    expect(column).toContain("Agente")
    expect(column).toContain(">Build<")
    expect(column).toContain('aria-haspopup="menu"')
    expect(column).toContain("Thinking")
    expect(column).toContain("Desactivado")
    expect(column).toContain('role="switch"')
    expect(column).not.toContain("Ultracode")
    const footer = between(html, "picker-footer")
    expect(footer).toContain(">Estándar<")
    expect(footer).toContain(">Rápido<")
    expect(footer).toContain("lucide-zap")
    expect(footer).toMatch(/<button[^>]*aria-pressed="false"[^>]*>(?:(?!<button).)*Ultracode</)
    expect(footer).toContain('aria-label="Permisos: Acceso completo"')
  })

  it("shows only the permissions menu in the footer when the model has no speed", () => {
    const footer = between(
      renderPanel({
        selection: { ...OPUS_HIGH, providerId: "codex", model: "gpt-6.1-sol", options: [] },
        tab: "codex",
      }),
      "picker-footer",
    )
    expect(footer).not.toContain("Estándar")
    expect(footer).not.toContain("Ultracode")
    expect(footer).toContain('aria-label="Permisos: Acceso completo"')
  })

  it("shows a broken provider's message only on its own tab and in its rail tooltip", () => {
    const message =
      "Claude Agent CLI is installed but failed to run. Timed out while running command."
    const broken = provider({ ...CLAUDE, status: "error", message })
    const own = renderPanel({ providers: [broken, CODEX], tab: "claude" })
    expect(between(own, "provider-notice")).toContain(message)
    expect(own).toMatch(new RegExp(`aria-label="Claude: No disponible. ${message}"`))
    const other = renderPanel({ providers: [broken, CODEX], tab: "codex" })
    expect(other).not.toContain('data-slot-name="provider-notice"')
    expect(other.split(message).length - 1).toBe(1)
  })

  it("disables a missing provider in the rail at half opacity, without a warning dot", () => {
    const html = renderPanel({
      providers: [provider({ ...CLAUDE, status: "warning", message: "Cuota baja" }), CODEX_MISSING],
    })
    const tab = html.match(/<button[^>]*aria-label="Codex: No disponible. No instalado"[^>]*>/)?.[0]
    expect(tab).toContain('disabled=""')
    expect(tab).toContain("opacity-50")
    expect(html).not.toContain("provider-warning")
    expect(html).toContain('aria-label="Claude: Limitado. Cuota baja"')
    expect(html).toContain('data-slot-name="rail-indicator"')
  })

  it("lists rows without slugs and with Ctrl shortcuts", () => {
    const list = between(renderPanel(), "model-list")
    expect(list).toContain("Ctrl+1")
    expect(list).toContain("Ctrl+3")
    expect(list).not.toContain("Ctrl+4<")
    expect(list).not.toContain(">claude-opus-5-5<")
  })

  it("shows the Command key on a Mac", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" })
    const list = between(renderPanel(), "model-list")
    expect(list).toContain("⌘1")
    expect(list).not.toContain("Ctrl+")
  })

  it("says No se encontraron modelos when the list is empty", () => {
    expect(renderPanel({ query: "zzz" })).toContain("No se encontraron modelos")
  })
})

describe("ModelPickerPanel favorites", () => {
  const OPUS: ReadonlySet<string> = new Set(["claude:claude-opus-5-5"])

  function rowOf(html: string, name: string): string {
    const end = html.indexOf(name)
    expect(end).toBeGreaterThan(-1)
    const start = html.lastIndexOf("<div", end)
    return html.slice(start, html.indexOf("</div>", end))
  }

  it("ends every row with a star after the shortcut", () => {
    const list = between(renderPanel({ favorites: NO_FAVORITES }), "model-list")
    expect(list.match(/aria-label="Marcar como favorito"/g)?.length).toBe(3)
    const row = rowOf(list, "Claude Fable 5.2")
    expect(row.indexOf("Ctrl+1")).toBeGreaterThan(-1)
    expect(row.indexOf('aria-label="Marcar como favorito"')).toBeLessThan(row.indexOf("Ctrl+1"))
  })

  it("reveals the star of a non-favorite on hover, highlight or focus only", () => {
    const row = rowOf(between(renderPanel({ favorites: NO_FAVORITES }), "model-list"), "Opus 5.5")
    const star = row.match(/<button[^>]*Marcar como favorito[^>]*>/)?.[0] ?? ""
    expect(star).toContain("opacity-0")
    expect(star).toContain("group-hover/row:opacity-100")
    expect(star).toContain("group-data-[selected=true]/row:opacity-100")
    expect(star).toContain("focus-visible:opacity-100")
    expect(star).toContain('aria-pressed="false"')
  })

  it("fills the star of a favorite and keeps it visible", () => {
    const html = renderPanel({ favorites: OPUS })
    const row = rowOf(between(html, "model-list"), "Opus 5.5")
    const star = row.match(/<button[^>]*Quitar de favoritos[^>]*>/)?.[0] ?? ""
    expect(star).toContain('aria-pressed="true"')
    expect(star).not.toContain("opacity-0")
    expect(row).toContain('fill="currentColor"')
    expect(row).toContain("text-warning")
    expect(between(html, "model-list").match(/aria-label="Quitar de favoritos"/g)?.length).toBe(1)
  })

  it("lists only the favorites on Favoritos and shows their stars on hover only", () => {
    const html = renderPanel({
      tab: "fav",
      favorites: new Set(["claude:claude-opus-5-5", "codex:gpt-6-luna"]),
    })
    const list = between(html, "model-list")
    expect(list).toContain("Claude Opus 5.5")
    expect(list).toContain("GPT-6 Luna")
    expect(list).not.toContain("Claude Fable 5.2")
    expect(list).not.toContain("GPT-6.1 Sol")
    const star = list.match(/<button[^>]*Quitar de favoritos[^>]*>/)?.[0] ?? ""
    expect(star).toContain("opacity-0")
    expect(star).toContain("group-hover/row:opacity-100")
  })

  it("says Aún no hay favoritos on an empty Favoritos tab", () => {
    expect(renderPanel({ tab: "fav", favorites: NO_FAVORITES })).toContain("Aún no hay favoritos")
    expect(renderPanel({ tab: "claude", favorites: NO_FAVORITES })).not.toContain(
      "Aún no hay favoritos",
    )
  })
})

describe("ModelTrigger", () => {
  function trigger(selection: ChatSelection, providers: readonly ProviderStatus[] = [CLAUDE]) {
    return renderToStaticMarkup(createElement(ModelTrigger, { providers, selection, open: false }))
  }

  it("shows Opus 5.5 and, in gray, Alto, without a chevron", () => {
    const html = trigger(OPUS_HIGH)
    expect(html).toContain('aria-label="Opus 5.5, Alto"')
    expect(html).toContain(">Opus 5.5<")
    expect(html).toMatch(/text-\(--ink-250\)[^"]*">Alto</)
    expect(html).not.toContain("lucide-chevron")
    expect(html).not.toContain("lucide-zap")
  })

  it("names Máximo, adds the bolt for fast mode and the flow icon for ultracode", () => {
    expect(trigger({ ...OPUS_HIGH, options: [{ id: "effort", value: "max" }] })).toContain(
      ">Máximo<",
    )
    const fast = trigger({
      ...OPUS_HIGH,
      options: [...OPUS_HIGH.options, { id: "fastMode", value: true }],
    })
    expect(fast).toContain("lucide-zap")
    const ultra = trigger(
      { ...OPUS_HIGH, options: [...OPUS_HIGH.options, { id: "ultracode", value: true }] },
      [RICH],
    )
    expect(ultra).toContain("lucide-workflow")
  })

  it("shows No disponible for a saved model that no longer exists", () => {
    expect(trigger({ ...OPUS_HIGH, model: "claude-gone" })).toContain("No disponible")
  })
})

describe("RuntimeModePanel", () => {
  function renderModes(
    supported: ProviderStatus["supportedRuntimeModes"],
    preview = "full-access",
  ) {
    return renderToStaticMarkup(
      createElement(RuntimeModePanel, {
        current: "full-access",
        preview: preview as "full-access",
        supported,
        providerName: "Claude",
        onPreview: () => undefined,
        onPick: () => undefined,
      }),
    )
  }

  it("shows Permisos, the four icons and previews the focused mode", () => {
    const html = renderModes([], "auto-accept-edits")
    expect(html).toContain(">Permisos<")
    for (const label of ["Supervisado", "Aceptar ediciones", "Automático", "Acceso completo"]) {
      expect(html).toContain(`aria-label="${label}"`)
    }
    for (const icon of [
      "lucide-lock",
      "lucide-feather",
      "lucide-shield-check",
      "lucide-shield-off",
    ]) {
      expect(html).toContain(icon)
    }
    expect(html).toContain("Aprueba las ediciones solo y pregunta antes de otras acciones.")
    expect(html).toContain("min-h-8")
    expect(html.match(/ disabled=""/g)).toBeNull()
  })

  it("disables the three modes the provider does not support", () => {
    const html = renderModes(["approval-required"], "auto")
    expect(html.match(/ disabled=""/g)?.length).toBe(3)
    expect(html).toContain("Claude no admite este modo")
  })
})

const CLAUDE_PERSONAL = provider({
  id: "claude",
  instanceId: "claude_personal",
  displayName: "Claude Personal",
  continuationKey: "claude:home:C:/personal",
  models: CLAUDE.models,
})

const CLAUDE_SAME_HOME = provider({
  id: "claude",
  instanceId: "claude_work",
  displayName: "Claude Work",
  continuationKey: CLAUDE.continuationKey,
  models: CLAUDE.models,
})

describe("provider instances in the picker", () => {
  it("orders the default instance first in the sections even when the list arrives shuffled", () => {
    const sections = pickerSections([CLAUDE_PERSONAL, CLAUDE, CODEX], "claude", null)
    expect(sections.map((section) => section.instanceId)).toEqual(["claude", "claude_personal"])
    expect(sections.map((section) => section.displayName)).toEqual(["Claude", "Claude Personal"])
  })

  it("renders the section header of an instance without models", () => {
    const empty = provider({ ...CLAUDE_PERSONAL, models: [] })
    const html = renderPanel({ providers: [CLAUDE, empty], tab: "claude" })
    expect(html).toContain('data-instance-id="claude_personal"')
    expect(html).toContain("Claude Personal")
    expect(
      pickerSections([CLAUDE, empty], "claude", null).map((section) => section.instanceId),
    ).toEqual(["claude", "claude_personal"])
  })

  it("lists each instance's models under its section on the driver tab", () => {
    const models = visibleModels([CLAUDE_PERSONAL, CLAUDE], "claude", "", null, NO_FAVORITES)
    expect(models.map((model) => model.instanceId)).toEqual([
      "claude",
      "claude",
      "claude",
      "claude_personal",
      "claude_personal",
      "claude_personal",
    ])
  })

  it("lets a thread switch between instances that share the continuation key", () => {
    const providers = [CLAUDE, CLAUDE_SAME_HOME, CLAUDE_PERSONAL]
    const lock = threadInstanceLock(true, OPUS_HIGH, providers)
    const sections = pickerSections(providers, "claude", lock)
    expect(sections.find((section) => section.instanceId === "claude_work")).toMatchObject({
      locked: false,
    })
    expect(sections.find((section) => section.instanceId === "claude_personal")).toMatchObject({
      locked: true,
      notice: PROVIDER_SWITCH_LOCKED_REASON,
    })
    const models = visibleModels(providers, "claude", "", lock, NO_FAVORITES)
    expect(
      models
        .filter((model) => model.instanceId === "claude_personal")
        .every((model) => model.disabled),
    ).toBe(true)
    expect(
      models
        .filter((model) => model.instanceId === "claude_work")
        .every((model) => !model.disabled),
    ).toBe(true)
  })

  it("keeps a deleted instance with its selection and marks it as eliminada", () => {
    const saved: ChatSelection = {
      ...OPUS_HIGH,
      instanceId: "claude_gone",
      continuationKey: "claude:home:C:/gone",
    }
    expect(resolveSelection(saved, [CLAUDE, CODEX])).toMatchObject({
      providerId: "claude",
      instanceId: "claude_gone",
      model: "claude-opus-5-5",
    })
    const sections = pickerSections([CLAUDE, CODEX], "claude", null, saved)
    expect(sections.map((section) => section.instanceId)).toEqual(["claude", "claude_gone"])
    expect(sections[sections.length - 1]).toMatchObject({
      instanceId: "claude_gone",
      displayName: "claude_gone (eliminada)",
      deleted: true,
    })
    const models = visibleModels([CLAUDE, CODEX], "claude", "", null, NO_FAVORITES, saved)
    expect(models[models.length - 1]).toMatchObject({
      instanceId: "claude_gone",
      slug: "claude-opus-5-5",
      disabled: true,
      deleted: true,
    })
    expect(models[0]?.instanceId).toBe("claude")
  })

  it("scopes favorites by instance and slug, with driver keys matching the default", () => {
    expect(favoriteKeyFor("claude", "claude-opus-5-5")).toBe(
      favoriteKey("claude", "claude-opus-5-5"),
    )
    const personal = new Set([favoriteKeyFor("claude_personal", "claude-opus-5-5")])
    const listed = visibleModels([CLAUDE, CLAUDE_PERSONAL], "fav", "", null, personal)
    expect(listed.map((model) => model.instanceId)).toEqual(["claude_personal"])
    const legacy = visibleModels(
      [CLAUDE, CLAUDE_PERSONAL],
      "fav",
      "",
      null,
      new Set(["claude:claude-opus-5-5"]),
    )
    expect(legacy.map((model) => model.instanceId)).toEqual(["claude"])
  })

  it("resolves and selects by instance, omitting the default instance id", () => {
    const saved: ChatSelection = { ...OPUS_HIGH, instanceId: "claude_personal" }
    expect(resolveSelection(saved, [CLAUDE, CLAUDE_PERSONAL])).toMatchObject({
      providerId: "claude",
      instanceId: "claude_personal",
      continuationKey: "claude:home:C:/personal",
    })
    const personal = selectModel(
      OPUS_HIGH,
      [CLAUDE, CLAUDE_PERSONAL],
      "claude",
      "claude-sonnet-5-5",
      "claude_personal",
    )
    expect(personal).toMatchObject({ instanceId: "claude_personal", model: "claude-sonnet-5-5" })
    const home = selectModel(
      personal,
      [CLAUDE, CLAUDE_PERSONAL],
      "claude",
      "claude-opus-5-5",
      "claude",
    )
    expect(home.instanceId).toBeUndefined()
    expect(home.continuationKey).toBe(CLAUDE.continuationKey)
  })
})

describe("instance badge", () => {
  it("shows for a valid color, with the higher-contrast text color", () => {
    const dark = provider({ ...CLAUDE, accentColor: "#111111" })
    expect(instanceBadge(dark, [dark])).toEqual({
      label: "Claude",
      color: "#111111",
      textColor: "#FFFFFF",
    })
    expect(badgeTextColor("#111111")).toBe("#FFFFFF")
    expect(badgeTextColor("#FAFAFA")).toBe("#000000")
  })

  it("shows with two or more enabled instances of the same driver", () => {
    expect(instanceBadge(CLAUDE, [CLAUDE, CLAUDE_PERSONAL])?.label).toBe("Claude")
    expect(instanceBadge(CLAUDE_PERSONAL, [CLAUDE, CLAUDE_PERSONAL])?.label).toBe("Claude Personal")
  })

  it("ignores a disabled candidate when the evaluated instance is enabled", () => {
    const off = provider({ ...CLAUDE_PERSONAL, enabled: false })
    expect(instanceBadge(CLAUDE, [CLAUDE, off])).toBeUndefined()
    expect(instanceBadge(off, [CLAUDE, off])).toBeUndefined()
  })

  it("distinguishes instances when every instance of the driver is disabled", () => {
    const offHome = provider({ ...CLAUDE, enabled: false })
    const offPersonal = provider({ ...CLAUDE_PERSONAL, enabled: false })
    expect(instanceBadge(offHome, [offHome, offPersonal])?.label).toBe("Claude")
    expect(instanceBadge(offPersonal, [offHome, offPersonal])?.label).toBe("Claude Personal")
  })

  it("renders the badge in the trigger next to the model", () => {
    const selection: ChatSelection = { ...OPUS_HIGH, instanceId: "claude_personal" }
    const html = renderToStaticMarkup(
      createElement(ModelTrigger, {
        providers: [CLAUDE, CLAUDE_PERSONAL],
        selection,
        open: false,
      }),
    )
    expect(html).toContain('data-slot-name="instance-badge"')
    expect(html).toContain(">Claude Personal<")
    expect(html).toContain("Claude Personal")
  })
})
