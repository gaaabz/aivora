import type { ProviderStatus } from "@aivora/contracts"
import { useCallback, useEffect, useSyncExternalStore } from "react"

export type RefreshableProviderId = string

export type ProvidersOutcome =
  | { readonly ok: true; readonly providers: readonly ProviderStatus[] }
  | { readonly ok: false; readonly refusal: { readonly code: string; readonly message: string } }

export interface ProvidersBridge {
  list(): Promise<ProvidersOutcome>
  refresh(instanceId?: string, refreshModels?: boolean): Promise<ProvidersOutcome>
}

export interface ProvidersState {
  readonly providers: readonly ProviderStatus[]
  readonly loading: boolean
  readonly error: string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function outcomeOf(answer: unknown): ProvidersOutcome {
  if (isRecord(answer) && answer.ok === true && Array.isArray(answer.providers)) {
    return { ok: true, providers: answer.providers as ProviderStatus[] }
  }
  if (isRecord(answer) && answer.ok === false && isRecord(answer.refusal)) {
    const { code, message } = answer.refusal
    if (typeof code === "string" && typeof message === "string") {
      return { ok: false, refusal: { code, message } }
    }
  }
  return {
    ok: false,
    refusal: { code: "providers_failed", message: "the providers answer was not readable" },
  }
}

export function readProvidersBridge(candidate: unknown): ProvidersBridge | undefined {
  if (!isRecord(candidate)) return undefined
  const { listProviders, refreshProviders } = candidate
  if (typeof listProviders !== "function" || typeof refreshProviders !== "function") {
    return undefined
  }
  return {
    list: async () => outcomeOf(await listProviders.call(candidate)),
    refresh: async (providerId, refreshModels) =>
      outcomeOf(await refreshProviders.call(candidate, providerId, refreshModels)),
  }
}

export interface ProvidersStore {
  getSnapshot(): ProvidersState
  subscribe(listener: () => void): () => void
  load(): Promise<void>
  refresh(instanceId?: string, refreshModels?: boolean): Promise<void>
}

export const PROVIDERS_RELOAD_MS = 10_000

const NO_BRIDGE_MESSAGE = "this window cannot reach the providers"

export function createProvidersStore(bridge: ProvidersBridge | undefined): ProvidersStore {
  let state: ProvidersState = { providers: [], loading: false, error: undefined }
  const listeners = new Set<() => void>()
  let pending = 0
  let reload: ReturnType<typeof setTimeout> | undefined

  const set = (next: ProvidersState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  const scheduleReload = (): void => {
    clearTimeout(reload)
    const settled =
      state.error === undefined &&
      state.providers.every((provider) => !provider.enabled || provider.status === "ready")
    if (settled) return
    reload = setTimeout(
      () => void run(() => (bridge as ProvidersBridge).list(), true),
      PROVIDERS_RELOAD_MS,
    )
  }

  async function run(request: () => Promise<ProvidersOutcome>, background = false): Promise<void> {
    if (bridge === undefined) {
      set({ ...state, loading: false, error: NO_BRIDGE_MESSAGE })
      return
    }
    clearTimeout(reload)
    if (!background) {
      pending += 1
      set({ ...state, loading: true })
    }
    let outcome: ProvidersOutcome
    try {
      outcome = await request()
    } catch (error) {
      outcome = {
        ok: false,
        refusal: {
          code: "providers_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
    if (!background) pending -= 1
    set(
      outcome.ok
        ? { providers: outcome.providers, loading: pending > 0, error: undefined }
        : { ...state, loading: pending > 0, error: outcome.refusal.message },
    )
    scheduleReload()
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load: () => run(() => (bridge as ProvidersBridge).list()),
    refresh: (instanceId, refreshModels) =>
      run(() => (bridge as ProvidersBridge).refresh(instanceId, refreshModels)),
  }
}

export interface UseProviders extends ProvidersState {
  refresh(instanceId?: string): Promise<void>
}

let sharedStore: ProvidersStore | undefined

function sharedProvidersStore(): ProvidersStore {
  sharedStore ??= createProvidersStore(
    readProvidersBridge((globalThis as { aivora?: unknown }).aivora),
  )
  return sharedStore
}

export function useProviders(): UseProviders {
  const store = sharedProvidersStore()
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    void store.load()
  }, [store])
  const refresh = useCallback((instanceId?: string) => store.refresh(instanceId, true), [store])
  return { ...state, refresh }
}
