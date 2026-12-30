import type { ProviderStatus, ProviderUsage, UsageLimitWindow } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { UsageCardBody } from "../src/layout/usage-card"
import { UsageRing } from "../src/layout/usage-ring"
import {
  pollUsage,
  USAGE_OLD_MS,
  USAGE_POLL_MS,
  UsageRings,
  UsageRingsView,
  usageAccountsOf,
} from "../src/layout/usage-rings"

const OUTER = 2 * Math.PI * 15.5
const INNER = 2 * Math.PI * 11
const FIVE_HOURS: UsageLimitWindow = { label: "5-hour", usedPercent: 35, status: "allowed" }
const WEEKLY: UsageLimitWindow = { label: "7-day", usedPercent: 80, status: "allowed" }

const NOW = Date.parse("2026-01-01T12:00:00.000Z")

function usage(limits: readonly UsageLimitWindow[], age = 0): ProviderUsage {
  return { limits, checkedAt: new Date(NOW - age).toISOString() }
}

function account(instanceId: string, overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    id: "claude",
    instanceId,
    continuationKey: instanceId,
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "2.1.300",
    status: "ready",
    auth: "authenticated",
    models: [],
    supportedRuntimeModes: [],
    reportsContextWindow: true,
    checkedAt: "2026-01-01T12:00:00.000Z",
    ...overrides,
  }
}

function rings(...providers: ProviderStatus[]): string {
  return renderToStaticMarkup(createElement(UsageRingsView, { providers, now: NOW }))
}

function card(provider: ProviderStatus): string {
  const [shown] = usageAccountsOf([provider], NOW)
  if (shown === undefined) throw new Error("missing account")
  return renderToStaticMarkup(createElement(UsageCardBody, { account: shown, now: NOW }))
}

function dash(percent: number, circumference: number): string {
  return `${((circumference * percent) / 100).toFixed(1)} ${circumference.toFixed(1)}`
}

function dasharrays(html: string): string[] {
  return [...html.matchAll(/stroke-dasharray="([^"]+)"/g)].map((match) => match[1] ?? "")
}

describe("UsageRing", () => {
  it("draws the outer ring from the 5 h percentage and the inner ring from the weekly one", () => {
    const html = renderToStaticMarkup(createElement(UsageRing, { primary: 65, secondary: 78 }))
    expect(dasharrays(html)).toEqual([dash(65, OUTER), dash(78, INNER)])
    expect(html).toContain('r="15.5"')
    expect(html).toContain('r="11"')
  })

  it("fills the ring completely at 100 percent", () => {
    const html = renderToStaticMarkup(createElement(UsageRing, { primary: 100, secondary: 89 }))
    expect(dasharrays(html)).toEqual([dash(100, OUTER), dash(89, INNER)])
    expect(dasharrays(html)[0]).toBe("97.4 97.4")
  })

  it("omits the inner ring when there is no weekly window", () => {
    const html = renderToStaticMarkup(createElement(UsageRing, { primary: 22, secondary: null }))
    expect(dasharrays(html)).toEqual([dash(22, OUTER)])
    expect(html).not.toContain('r="11"')
  })

  it("colors by remaining quota: red below 25, amber below 50, green otherwise", () => {
    const stroke = (percent: number): string =>
      renderToStaticMarkup(createElement(UsageRing, { primary: percent, secondary: null }))
    expect(stroke(22)).toContain('stroke="var(--danger)"')
    expect(stroke(24)).toContain('stroke="var(--danger)"')
    expect(stroke(25)).toContain('stroke="var(--warning)"')
    expect(stroke(49)).toContain('stroke="var(--warning)"')
    expect(stroke(50)).toContain('stroke="var(--success)"')
  })

  it("renders its center content", () => {
    const html = renderToStaticMarkup(
      createElement(UsageRing, { primary: 65, secondary: 78 }, createElement("i", null, "logo")),
    )
    expect(html).toContain("<i>logo</i>")
  })
})

describe("the usage rings", () => {
  it("draws one ring per connected account, each with its own windows", () => {
    const html = rings(
      account("claude", { usage: usage([FIVE_HOURS, WEEKLY]) }),
      account("claude_work", { displayName: "Claude trabajo", usage: usage([WEEKLY]) }),
      account("codex", { id: "codex", displayName: "Codex", usage: usage([FIVE_HOURS]) }),
    )
    expect([...html.matchAll(/aria-label="(Uso de [^"]+)"/g)].map((match) => match[1])).toEqual([
      "Uso de Claude",
      "Uso de Claude trabajo",
      "Uso de Codex",
    ])
    expect(dasharrays(html)).toEqual([
      dash(65, OUTER),
      dash(20, INNER),
      dash(20, OUTER),
      dash(65, OUTER),
    ])
  })

  it("leaves out the accounts that are off or signed out and the other providers", () => {
    const known = usage([FIVE_HOURS])
    expect(
      rings(
        account("off", { enabled: false, usage: known }),
        account("out", { auth: "unauthenticated", usage: known }),
        account("unsure", { auth: "unknown" }),
        account("acp", { id: "acp", usage: known }),
      ),
    ).toBe("")
  })

  it("keeps the ring of an account that could not be checked but has a known value", () => {
    expect(rings(account("claude", { auth: "unknown", usage: usage([FIVE_HOURS]) }))).toContain(
      'aria-label="Uso de Claude"',
    )
  })

  it("says that there is no data instead of hiding the ring or drawing a number", () => {
    for (const empty of [
      account("claude"),
      account("claude", { usage: usage([{ label: "sin medir", status: "allowed" }]) }),
    ]) {
      const html = rings(empty)
      expect(html).toContain('aria-label="Uso de Claude: sin datos todavía"')
      expect(dasharrays(html)).toEqual([])
      expect(card(empty)).toContain("Sin datos todavía")
      expect(card(empty).replace(/<[^>]*>/g, "")).not.toMatch(/[\d%]/)
    }
  })

  it("marks a value as old by its age or because a window already reset", () => {
    const reset = { ...FIVE_HOURS, resetsAt: "2026-01-01T11:59:00.000Z" }
    const aged = account("claude", { usage: usage([FIVE_HOURS], USAGE_OLD_MS + 60_000) })
    for (const old of [aged, account("claude", { usage: usage([reset]) })]) {
      expect(rings(old)).toContain('aria-label="Uso de Claude: dato antiguo"')
      expect(rings(old)).toContain("opacity-50")
      expect(card(old)).toContain("Dato antiguo")
    }
    expect(card(aged)).toContain("hace 16 min")
    expect(rings(account("claude", { usage: usage([FIVE_HOURS], USAGE_OLD_MS) }))).not.toContain(
      "antiguo",
    )
  })

  it("shows in the card what is left of every window, when it resets and when it was read", () => {
    const html = card(
      account("codex", {
        id: "codex",
        displayName: "Codex",
        usage: usage([{ ...FIVE_HOURS, resetsAt: "2026-01-01T14:00:00.000Z" }, WEEKLY], 120_000),
      }),
    )
    expect(html).toContain("Uso de Codex")
    expect(html).toContain("65 % restante")
    expect(html).toContain("20 % restante")
    expect(html).toContain("se restablece")
    expect(html).toContain("Actualizado hace 2 min")
    expect(html.match(/bg-danger/g)).toHaveLength(1)
  })

  it("asks once at the start and then once per interval until it stops", () => {
    vi.useFakeTimers()
    try {
      const load = vi.fn(async () => undefined)
      const stop = pollUsage({ load })
      expect(load).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(USAGE_POLL_MS * 2)
      expect(load).toHaveBeenCalledTimes(3)
      stop()
      vi.advanceTimersByTime(USAGE_POLL_MS * 2)
      expect(load).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("draws nothing without the desktop bridge", () => {
    expect(renderToStaticMarkup(createElement(UsageRings))).toBe("")
  })
})
