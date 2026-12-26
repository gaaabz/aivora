import { describe, expect, it } from "vitest"

import { createModelFavoritesStore } from "../src/chat/model-favorites"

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

describe("model favorites store", () => {
  it("toggles a provider:model key on and off", () => {
    const store = createModelFavoritesStore(memoryStorage())
    expect(store.has("claude:claude-opus-5-5")).toBe(false)
    store.toggle("claude:claude-opus-5-5")
    expect(store.has("claude:claude-opus-5-5")).toBe(true)
    expect([...store.getSnapshot()]).toEqual(["claude:claude-opus-5-5"])
    store.toggle("claude:claude-opus-5-5")
    expect(store.has("claude:claude-opus-5-5")).toBe(false)
    expect(store.getSnapshot().size).toBe(0)
  })

  it("persists across reloads", () => {
    const storage = memoryStorage()
    createModelFavoritesStore(storage).toggle("codex:gpt-6-luna")
    expect(createModelFavoritesStore(storage).has("codex:gpt-6-luna")).toBe(true)
  })

  it("notifies subscribers with a new snapshot on every toggle", () => {
    const store = createModelFavoritesStore(memoryStorage())
    const seen: ReadonlySet<string>[] = []
    const unsubscribe = store.subscribe(() => seen.push(store.getSnapshot()))
    const before = store.getSnapshot()
    store.toggle("claude:claude-opus-5-5")
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toBe(before)
    expect(store.getSnapshot()).toBe(seen[0])
    unsubscribe()
    store.toggle("claude:claude-opus-5-5")
    expect(seen).toHaveLength(1)
  })

  it("lives in memory when storage fails", () => {
    const broken: Storage = {
      ...memoryStorage(),
      getItem: () => {
        throw new Error("denied")
      },
      setItem: () => {
        throw new Error("denied")
      },
    }
    const store = createModelFavoritesStore(broken)
    store.toggle("claude:claude-opus-5-5")
    expect(store.has("claude:claude-opus-5-5")).toBe(true)
  })

  it("ignores corrupt stored data", () => {
    const storage = memoryStorage()
    storage.setItem("aivora.model-favorites", "{not json")
    expect(createModelFavoritesStore(storage).getSnapshot().size).toBe(0)
    storage.setItem("aivora.model-favorites", JSON.stringify({ a: 1 }))
    expect(createModelFavoritesStore(storage).getSnapshot().size).toBe(0)
    storage.setItem("aivora.model-favorites", JSON.stringify(["codex:gpt-6-luna", 3]))
    expect([...createModelFavoritesStore(storage).getSnapshot()]).toEqual(["codex:gpt-6-luna"])
  })
})
