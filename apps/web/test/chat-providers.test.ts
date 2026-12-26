import type { ProviderStatus } from "@aivora/contracts"
import { describe, expect, it, vi } from "vitest"
import {
  createProvidersStore,
  PROVIDERS_RELOAD_MS,
  type ProvidersOutcome,
  readProvidersBridge,
} from "@/chat/providers"

const CLAUDE = {
  id: "claude",
  instanceId: "claude",
  continuationKey: "claude:home:/home/user/.claude",
  displayName: "Claude",
  enabled: true,
  installed: true,
  version: "2.1.300",
  status: "ready",
  auth: "authenticated",
  models: [],
  supportedRuntimeModes: [],
  reportsContextWindow: true,
  checkedAt: "2026-01-01T00:00:00.000Z",
} satisfies ProviderStatus

describe("readProvidersBridge", () => {
  it("reads the two bridge functions and nothing else", async () => {
    const calls: unknown[][] = []
    const bridge = readProvidersBridge({
      listProviders: async () => ({ ok: true, providers: [CLAUDE] }),
      refreshProviders: async (...args: unknown[]) => {
        calls.push(args)
        return { ok: true, providers: [] }
      },
    })
    expect(bridge).toBeDefined()
    await expect(bridge?.list()).resolves.toEqual({ ok: true, providers: [CLAUDE] })
    await bridge?.refresh("codex", true)
    expect(calls).toEqual([["codex", true]])
  })

  it("is undefined without a bridge", () => {
    expect(readProvidersBridge(undefined)).toBeUndefined()
    expect(readProvidersBridge({ listProviders: async () => ({}) })).toBeUndefined()
  })

  it("turns an unreadable answer into a refusal", async () => {
    const bridge = readProvidersBridge({
      listProviders: async () => "nope",
      refreshProviders: async () => undefined,
    })
    await expect(bridge?.list()).resolves.toMatchObject({ ok: false })
  })
})

describe("the providers store behind useProviders", () => {
  it("loads the list and tracks loading", async () => {
    let release: (() => void) | undefined
    const store = createProvidersStore({
      list: () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, providers: [CLAUDE] })
        }),
      refresh: async () => ({ ok: true, providers: [] }),
    })
    const seen: boolean[] = []
    store.subscribe(() => seen.push(store.getSnapshot().loading))
    const loading = store.load()
    expect(store.getSnapshot().loading).toBe(true)
    release?.()
    await loading
    expect(store.getSnapshot()).toEqual({ providers: [CLAUDE], loading: false, error: undefined })
    expect(seen).toEqual([true, false])
  })

  it("refreshes one provider and keeps the last list on a refusal", async () => {
    const asked: unknown[][] = []
    const store = createProvidersStore({
      list: async () => ({ ok: true, providers: [CLAUDE] }),
      refresh: async (...args) => {
        asked.push(args)
        return { ok: false, refusal: { code: "providers_failed", message: "down" } }
      },
    })
    await store.load()
    await store.refresh("claude", true)
    expect(asked).toEqual([["claude", true]])
    expect(store.getSnapshot()).toEqual({ providers: [CLAUDE], loading: false, error: "down" })
  })

  it("asks again on its own until every enabled provider is ready", async () => {
    vi.useFakeTimers()
    try {
      const answers: ProvidersOutcome[] = [
        { ok: false, refusal: { code: "backend_unreachable", message: "timeout" } },
        { ok: true, providers: [{ ...CLAUDE, status: "warning", auth: "unknown" }] },
        { ok: true, providers: [CLAUDE] },
      ]
      const list = vi.fn(async () => answers[list.mock.calls.length - 1] as ProvidersOutcome)
      const store = createProvidersStore({ list, refresh: list })
      await store.load()
      expect(store.getSnapshot().error).toBe("timeout")
      await vi.advanceTimersByTimeAsync(PROVIDERS_RELOAD_MS)
      expect(store.getSnapshot()).toMatchObject({ error: undefined, loading: false })
      await vi.advanceTimersByTimeAsync(PROVIDERS_RELOAD_MS)
      expect(store.getSnapshot().providers).toEqual([CLAUDE])
      await vi.advanceTimersByTimeAsync(PROVIDERS_RELOAD_MS * 3)
      expect(list).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("says so when the window has no bridge", async () => {
    const store = createProvidersStore(undefined)
    await store.load()
    expect(store.getSnapshot().error).toBe("this window cannot reach the providers")
  })
})
