import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { UsageLimitWindow } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaudeQueryFn } from "../src/providers/claude/claude-adapter.ts"
import { probeClaudeAuth } from "../src/providers/claude/claude-probe.ts"
import { codexLimits } from "../src/providers/codex/codex-items.ts"
import { type AuthProbeResult, createProviderRegistry } from "../src/providers/registry.ts"
import { PROVIDER_USAGE_FILE } from "../src/providers/usage-store.ts"

const FIVE_HOURS: UsageLimitWindow = { label: "5-hour", usedPercent: 35, status: "allowed" }
const WEEKLY: UsageLimitWindow = { label: "7-day", usedPercent: 80, status: "allowed" }
const RESET = "2027-01-01T00:00:00.000Z"

let dataDir: string
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "aivora-usage-"))
})
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

function claudeAnswering(usage?: () => Promise<unknown>) {
  const prompts = vi.fn()
  const query = ((params: { prompt: AsyncIterable<unknown> }) => {
    void (async () => {
      for await (const message of params.prompt) prompts(message)
    })()
    return {
      initializationResult: async () => ({ account: { tokenSource: "claude.ai" }, models: [] }),
      close: () => undefined,
      ...(usage === undefined
        ? {}
        : { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: usage }),
    }
  }) as unknown as ClaudeQueryFn
  return { query, prompts }
}

describe("the usage that Claude gives without a run", () => {
  it("reads the measured windows and sends no message", async () => {
    const usage = vi.fn(async () => ({
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 35, resets_at: RESET },
        seven_day: { utilization: 100, resets_at: null },
        seven_day_opus: { utilization: null, resets_at: null },
      },
    }))
    const { query, prompts } = claudeAnswering(usage)
    expect((await probeClaudeAuth({ query, env: {} })).limits).toEqual([
      { label: "5-hour", usedPercent: 35, status: "allowed", resetsAt: RESET },
      { label: "7-day", usedPercent: 100, status: "rejected" },
    ])
    expect(usage).toHaveBeenCalledExactlyOnceWith({ skipBehaviors: true })
    expect(prompts).not.toHaveBeenCalled()
  })

  it("stays signed in without a number when the usage fails or does not exist", async () => {
    for (const usage of [undefined, () => Promise.reject(new Error("offline"))]) {
      const result = await probeClaudeAuth({ query: claudeAnswering(usage).query, env: {} })
      expect(result.auth).toBe("authenticated")
      expect(result.limits).toBeUndefined()
    }
  })

  it("knows that an API key has no plan windows", async () => {
    const { query } = claudeAnswering(async () => ({
      subscription_type: null,
      rate_limits_available: false,
      rate_limits: null,
    }))
    expect((await probeClaudeAuth({ query, env: {} })).limits).toEqual([])
  })
})

describe("the usage that Codex gives", () => {
  it("ignores the limits of a single model", () => {
    const primary = { usedPercent: 12, windowDurationMins: 300 }
    expect(codexLimits({ limitId: "codex_other", primary })).toEqual([])
    expect(codexLimits({ limitId: "codex", primary })).toHaveLength(1)
  })
})

describe("the last known usage of each account", () => {
  function registryWith(auth: () => AuthProbeResult) {
    let clock = Date.parse("2026-01-01T12:00:00.000Z")
    const registry = createProviderRegistry({
      env: {},
      dataDir,
      versionProbe: async () => ({ kind: "ok", version: "2.1.300" }),
      now: () => new Date(clock),
    })
    registry.registerProbe("claude", { probeAuth: async () => auth() })
    return {
      registry,
      advance: (ms: number) => {
        clock += ms
      },
      usage: async () => (await registry.refresh("claude"))[0]?.usage,
    }
  }
  const signedIn = (limits?: readonly UsageLimitWindow[]): AuthProbeResult => ({
    status: "authenticated",
    ...(limits === undefined ? {} : { limits }),
  })

  it("keeps the value and its time when a later check brings none", async () => {
    let answer = signedIn([FIVE_HOURS])
    const { usage, advance } = registryWith(() => answer)
    const first = { limits: [FIVE_HOURS], checkedAt: "2026-01-01T12:00:00.000Z" }
    expect(await usage()).toEqual(first)
    answer = signedIn()
    advance(3_600_000)
    expect(await usage()).toEqual(first)
    answer = { status: "unknown" }
    expect(await usage()).toEqual(first)
  })

  it("keeps the value after a restart", async () => {
    await registryWith(() => signedIn([FIVE_HOURS])).usage()
    expect(await registryWith(() => signedIn()).usage()).toMatchObject({ limits: [FIVE_HOURS] })
  })

  it("forgets the value on a sign-out or when the account has no windows", async () => {
    for (const next of [signedIn([]), { status: "unauthenticated" } as const]) {
      let answer: AuthProbeResult = signedIn([FIVE_HOURS])
      const { usage } = registryWith(() => answer)
      expect(await usage()).toBeDefined()
      answer = next
      expect(await usage()).toBeUndefined()
    }
  })

  it("adds what a run reports, window by window, only to a known account", async () => {
    const { registry, advance, usage } = registryWith(() => signedIn())
    expect(await usage()).toBeUndefined()
    registry.recordLimits("claude", [FIVE_HOURS])
    registry.recordLimits("claude", [WEEKLY])
    advance(60_000)
    registry.recordLimits("claude", [{ ...FIVE_HOURS, usedPercent: 40 }])
    registry.recordLimits("claude", [{ label: "7-day", status: "allowed" }])
    registry.recordLimits("ghost", [FIVE_HOURS])
    expect(await usage()).toEqual({
      limits: [{ ...FIVE_HOURS, usedPercent: 40 }, WEEKLY],
      checkedAt: "2026-01-01T12:00:00.000Z",
    })
    registry.recordLimits("claude", [FIVE_HOURS, WEEKLY])
    expect((await usage())?.checkedAt).toBe("2026-01-01T12:01:00.000Z")
  })

  it("starts without data from a damaged file", async () => {
    for (const text of ["{", "null", '{"claude":{"limits":"x"},"codex":null}']) {
      writeFileSync(join(dataDir, PROVIDER_USAGE_FILE), text)
      expect(await registryWith(() => signedIn()).usage()).toBeUndefined()
    }
  })
})
