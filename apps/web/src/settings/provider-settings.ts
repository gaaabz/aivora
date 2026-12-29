import type {
  ProviderCustomModel,
  ProviderEnvironmentVariable,
  ProviderSettings,
  ProviderSettingsEntry,
  ProviderSettingsProviderId,
} from "@aivora/contracts"
import { useEffect, useMemo, useSyncExternalStore } from "react"

export type ProviderSettingsOutcome =
  | { readonly ok: true; readonly settings: ProviderSettings }
  | { readonly ok: false; readonly refusal: { readonly code: string; readonly message: string } }

export interface ProviderSettingsBridge {
  get(): Promise<ProviderSettingsOutcome>
  set(settings: ProviderSettings): Promise<ProviderSettingsOutcome>
}

export interface ProviderSettingsState {
  readonly settings: ProviderSettings | undefined
  readonly loading: boolean
  readonly error: string | undefined
}

export type TextField = "binaryPath" | "homePath" | "launchArgs"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function outcomeOf(answer: unknown): ProviderSettingsOutcome {
  if (isRecord(answer) && answer.ok === true && isRecord(answer.settings)) {
    return { ok: true, settings: answer.settings as unknown as ProviderSettings }
  }
  if (isRecord(answer) && answer.ok === false && isRecord(answer.refusal)) {
    const { code, message } = answer.refusal
    if (typeof code === "string" && typeof message === "string") {
      return { ok: false, refusal: { code, message } }
    }
  }
  return {
    ok: false,
    refusal: { code: "settings_failed", message: "la respuesta de los ajustes no se pudo leer" },
  }
}

export function readProviderSettingsBridge(candidate: unknown): ProviderSettingsBridge | undefined {
  if (!isRecord(candidate)) return undefined
  const { getProviderSettings, setProviderSettings } = candidate
  if (typeof getProviderSettings !== "function" || typeof setProviderSettings !== "function") {
    return undefined
  }
  return {
    get: async () => outcomeOf(await getProviderSettings.call(candidate)),
    set: async (settings) => outcomeOf(await setProviderSettings.call(candidate, settings)),
  }
}

export const EMPTY_PROVIDER_SETTINGS: ProviderSettings = { version: 1, providers: {} }

export function entryOf(
  settings: ProviderSettings | undefined,
  id: ProviderSettingsProviderId,
): ProviderSettingsEntry {
  return settings?.providers[id] ?? {}
}

function withEntry(
  settings: ProviderSettings,
  id: ProviderSettingsProviderId,
  change: (entry: ProviderSettingsEntry) => ProviderSettingsEntry,
): ProviderSettings {
  return {
    ...settings,
    providers: { ...settings.providers, [id]: change(entryOf(settings, id)) },
  }
}

function withoutKey(
  entry: ProviderSettingsEntry,
  key: keyof ProviderSettingsEntry,
): ProviderSettingsEntry {
  const { [key]: _removed, ...rest } = entry
  return rest
}

export function withText(
  settings: ProviderSettings,
  id: ProviderSettingsProviderId,
  field: TextField,
  value: string,
): ProviderSettings {
  const text = value.trim()
  return withEntry(settings, id, (entry) =>
    text === "" ? withoutKey(entry, field) : { ...entry, [field]: text },
  )
}

export function withEnabled(
  settings: ProviderSettings,
  id: ProviderSettingsProviderId,
  enabled: boolean,
): ProviderSettings {
  return withEntry(settings, id, (entry) => ({ ...entry, enabled }))
}

export function withEnvironment(
  settings: ProviderSettings,
  id: ProviderSettingsProviderId,
  environment: readonly ProviderEnvironmentVariable[],
): ProviderSettings {
  return withEntry(settings, id, (entry) =>
    environment.length === 0 ? withoutKey(entry, "environment") : { ...entry, environment },
  )
}

export function withCustomModels(
  settings: ProviderSettings,
  id: ProviderSettingsProviderId,
  customModels: readonly ProviderCustomModel[],
): ProviderSettings {
  return withEntry(settings, id, (entry) =>
    customModels.length === 0 ? withoutKey(entry, "customModels") : { ...entry, customModels },
  )
}

export interface ProviderSettingsStore {
  getSnapshot(): ProviderSettingsState
  subscribe(listener: () => void): () => void
  load(): Promise<void>
  update(change: (settings: ProviderSettings) => ProviderSettings): Promise<boolean>
}

const NO_BRIDGE_MESSAGE = "esta ventana no puede acceder a los ajustes de los proveedores"
const NOT_LOADED_MESSAGE = "los ajustes de los proveedores aún no se han cargado"

export function createProviderSettingsStore(
  bridge: ProviderSettingsBridge | undefined,
): ProviderSettingsStore {
  let state: ProviderSettingsState = { settings: undefined, loading: false, error: undefined }
  const listeners = new Set<() => void>()
  let queue: Promise<unknown> = Promise.resolve()

  const set = (next: ProviderSettingsState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  async function request(
    call: (bridge: ProviderSettingsBridge) => Promise<ProviderSettingsOutcome>,
  ): Promise<ProviderSettingsOutcome> {
    try {
      return await call(bridge as ProviderSettingsBridge)
    } catch (error) {
      return {
        ok: false,
        refusal: {
          code: "settings_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }

  async function runLoad(): Promise<void> {
    if (bridge === undefined) {
      set({ ...state, loading: false, error: NO_BRIDGE_MESSAGE })
      return
    }
    set({ ...state, loading: true })
    const outcome = await request((target) => target.get())
    set(
      outcome.ok
        ? { settings: outcome.settings, loading: false, error: undefined }
        : { ...state, loading: false, error: outcome.refusal.message },
    )
  }

  async function runUpdate(
    change: (settings: ProviderSettings) => ProviderSettings,
  ): Promise<boolean> {
    if (bridge === undefined) {
      set({ ...state, error: NO_BRIDGE_MESSAGE })
      return false
    }
    const current = state.settings
    if (current === undefined) {
      set({ ...state, error: NOT_LOADED_MESSAGE })
      return false
    }
    const next = change(current)
    if (JSON.stringify(next) === JSON.stringify(current)) {
      if (state.error !== undefined) set({ ...state, error: undefined })
      return true
    }
    const outcome = await request((target) => target.set(next))
    if (outcome.ok) {
      set({ settings: outcome.settings, loading: false, error: undefined })
      return true
    }
    set({ ...state, error: outcome.refusal.message })
    return false
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load: () => runLoad(),
    update(change) {
      const result = queue.then(() => runUpdate(change))
      queue = result.catch(() => undefined)
      return result
    },
  }
}

export interface UseProviderSettings extends ProviderSettingsState {
  update(change: (settings: ProviderSettings) => ProviderSettings): Promise<boolean>
}

export function useProviderSettings(): UseProviderSettings {
  const store = useMemo(
    () =>
      createProviderSettingsStore(
        readProviderSettingsBridge((globalThis as { aivora?: unknown }).aivora),
      ),
    [],
  )
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    void store.load()
  }, [store])
  return { ...state, update: store.update }
}
