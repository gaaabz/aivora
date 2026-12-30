import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ProviderUsage, UsageLimitWindow } from "@aivora/contracts"

export const PROVIDER_USAGE_FILE = "provider-usage.json"

export interface UsageStore {
  get(instanceId: string): ProviderUsage | undefined
  replace(instanceId: string, limits: readonly UsageLimitWindow[]): void
  merge(instanceId: string, limits: readonly UsageLimitWindow[]): void
}

function isMeasured(value: unknown): value is UsageLimitWindow {
  if (typeof value !== "object" || value === null) return false
  const { label, usedPercent, resetsAt } = value as Record<string, unknown>
  return (
    typeof label === "string" &&
    Number.isFinite(usedPercent) &&
    (resetsAt === undefined || typeof resetsAt === "string")
  )
}

function readUsage(file: string | undefined): Map<string, ProviderUsage> {
  const known = new Map<string, ProviderUsage>()
  if (file === undefined) return known
  try {
    const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, Partial<ProviderUsage>>
    for (const [instanceId, usage] of Object.entries(stored)) {
      const { checkedAt, limits } = usage ?? {}
      if (typeof checkedAt !== "string" || Number.isNaN(Date.parse(checkedAt))) continue
      if (!Array.isArray(limits)) continue
      const measured = limits.filter(isMeasured)
      if (measured.length > 0) known.set(instanceId, { limits: measured, checkedAt })
    }
  } catch {}
  return known
}

export function createUsageStore(dataDir: string | undefined, now: () => Date): UsageStore {
  const file = dataDir === undefined ? undefined : join(dataDir, PROVIDER_USAGE_FILE)
  const known = readUsage(file)

  function save(): void {
    if (dataDir === undefined || file === undefined) return
    const temporary = `${file}.${process.pid}.tmp`
    try {
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(temporary, `${JSON.stringify(Object.fromEntries(known), null, 2)}\n`)
      renameSync(temporary, file)
    } catch {
      try {
        rmSync(temporary, { force: true })
      } catch {}
    }
  }

  function replace(
    instanceId: string,
    limits: readonly UsageLimitWindow[],
    checkedAt: string = now().toISOString(),
  ): void {
    const measured = limits.filter(isMeasured)
    if (measured.length > 0) {
      known.set(instanceId, { limits: measured, checkedAt })
    } else if (!known.delete(instanceId)) {
      return
    }
    save()
  }

  return {
    get: (instanceId) => known.get(instanceId),
    replace: (instanceId, limits) => replace(instanceId, limits),
    merge(instanceId, limits) {
      const fresh = new Map(limits.filter(isMeasured).map((window) => [window.label, window]))
      if (fresh.size === 0) return
      const previous = known.get(instanceId)
      const merged = new Map(previous?.limits.map((window) => [window.label, window] as const))
      const complete = [...merged.keys()].every((label) => fresh.has(label))
      for (const [label, window] of fresh) merged.set(label, window)
      replace(instanceId, [...merged.values()], complete ? undefined : previous?.checkedAt)
    },
  }
}
