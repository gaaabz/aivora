import { browserStorage } from "./model-picker"

const STORAGE_KEY = "aivora.model-favorites"

export interface ModelFavoritesStore {
  readonly getSnapshot: () => ReadonlySet<string>
  readonly subscribe: (listener: () => void) => () => void
  readonly has: (key: string) => boolean
  readonly toggle: (key: string) => void
}

function readStored(storage: Storage | undefined): ReadonlySet<string> {
  try {
    const raw = storage?.getItem(STORAGE_KEY)
    if (raw === null || raw === undefined) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"))
  } catch {
    return new Set()
  }
}

export function createModelFavoritesStore(storage?: Storage): ModelFavoritesStore {
  let state = readStored(storage)
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    has: (key) => state.has(key),
    toggle: (key) => {
      const next = new Set(state)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      state = next
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify([...state]))
      } catch {}
      for (const listener of listeners) listener()
    },
  }
}

export const modelFavoritesStore: ModelFavoritesStore = createModelFavoritesStore(browserStorage())
