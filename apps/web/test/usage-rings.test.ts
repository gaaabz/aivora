import type { UsageLimitWindow } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { UsageCardBody, type UsageProvider } from "../src/layout/usage-card"
import { UsageRing } from "../src/layout/usage-ring"
import { UsageRings, UsageRingsView, usageOf } from "../src/layout/usage-rings"

const OUTER = 2 * Math.PI * 15.5
const INNER = 2 * Math.PI * 11
const FIVE_HOURS: UsageLimitWindow = { label: "5-hour", usedPercent: 35, status: "allowed" }
const WEEKLY: UsageLimitWindow = { label: "7-day", usedPercent: 80, status: "allowed" }

function measured(providerId: string, limits: readonly UsageLimitWindow[]): UsageProvider {
  const usage = usageOf(providerId, limits)
  if (usage === null) throw new Error("missing usage")
  return usage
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

describe("usageOf", () => {
  it("keeps only the windows that the provider measured", () => {
    const usage = measured("claude", [FIVE_HOURS, { label: "sin medir", status: "allowed" }])
    expect(usage).toEqual({ id: "claude", name: "Claude", windows: [FIVE_HOURS] })
  })

  it("has nothing to show without a run, without measures or for another provider", () => {
    expect(usageOf(undefined, [FIVE_HOURS])).toBeNull()
    expect(usageOf("claude", [])).toBeNull()
    expect(usageOf("codex", [{ label: "sin medir", status: "allowed" }])).toBeNull()
    expect(usageOf("otro", [FIVE_HOURS])).toBeNull()
  })
})

describe("UsageCardBody", () => {
  it("shows the remaining quota of every window and flags the low one", () => {
    const provider = measured("codex", [FIVE_HOURS, WEEKLY])
    const html = renderToStaticMarkup(createElement(UsageCardBody, { provider }))
    expect(html).toContain("Uso de Codex")
    expect(html).toContain("65 % restante")
    expect(html).toContain("20 % restante")
    expect(html.match(/bg-danger/g)).toHaveLength(1)
  })
})

describe("UsageRings", () => {
  it("draws the measured windows of the provider", () => {
    const usage = measured("claude", [FIVE_HOURS, WEEKLY])
    const html = renderToStaticMarkup(createElement(UsageRingsView, { usage }))
    expect(html).toContain('aria-label="Uso de Claude"')
    expect(dasharrays(html)).toEqual([dash(65, OUTER), dash(20, INNER)])
  })

  it("draws nothing when no usage is known", () => {
    expect(renderToStaticMarkup(createElement(UsageRings))).toBe("")
  })
})
