import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ModelOptionChoice } from "@aivora/contracts"
import bundledJson from "./model-catalog.bundled.json" with { type: "json" }

export const MODEL_MANIFEST_URL =
  "https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/provider/model-manifest.json"
export const MODEL_MANIFEST_MAX_BYTES = 1_048_576
export const MODEL_MANIFEST_TIMEOUT_MS = 10_000
export const MODEL_MANIFEST_BACKGROUND_TTL_MS = 3_600_000
export const MODEL_MANIFEST_ON_DEMAND_TTL_MS = 300_000
export const MODEL_MANIFEST_FAILURE_TTL_MS = 300_000

export type ClaudeCodeAdapter = {
  readonly minVersion?: string
  readonly maxVersionExclusive?: string
  readonly fixedContextWindowTokens?: number
}
export interface ManifestAdapter {
  readonly claudeCode?: ClaudeCodeAdapter
  readonly codex?: { readonly minVersion?: string }
}
export interface ManifestDescriptorRef {
  readonly id: string
  readonly type: string
  readonly options?: readonly ModelOptionChoice[]
  readonly promptInjectedValues?: readonly string[]
}
export interface ManifestProfile {
  readonly capabilities?: {
    readonly optionDescriptors?: readonly ManifestDescriptorRef[]
    readonly effort?: boolean
    readonly fastMode?: boolean
  }
  readonly adapter?: ManifestAdapter
}
export interface ManifestModelEntry {
  readonly slug: string
  readonly name: string
  readonly shortName?: string
  readonly aliases?: readonly string[]
  readonly status: "current" | "legacy"
  readonly releasedAt?: string
  readonly profile?: string
  readonly adapter?: ManifestAdapter
}
export interface ManifestProviderSection {
  readonly defaults?: { readonly chat?: string }
  readonly profiles: Readonly<Record<string, ManifestProfile>>
  readonly models: readonly ManifestModelEntry[]
}
export interface ModelManifest {
  readonly version: 1
  readonly updatedAtMs: number
  readonly providers: {
    readonly claudeAgent?: ManifestProviderSection
    readonly codex?: ManifestProviderSection
  }
}
export type ModelManifestRefreshMode = "background" | "onDemand" | "force"
export interface ModelManifestResponseLike {
  readonly status: number
  readonly headers: { get(name: string): string | null }
  text(): Promise<string>
}
export type ModelManifestFetch = (
  url: string,
  init: {
    readonly signal: AbortSignal
    readonly headers: Readonly<Record<string, string>>
    readonly redirect: string
    readonly credentials: string
  },
) => Promise<ModelManifestResponseLike>
export interface ModelManifestSource {
  current(): ModelManifest
  refresh(mode?: ModelManifestRefreshMode): Promise<void>
  onChange(listener: (manifest: ModelManifest) => void): void
}
export interface ModelManifestSourceOptions {
  readonly env?: Record<string, string | undefined>
  readonly dataDir?: string
  readonly fetchFn?: ModelManifestFetch
  readonly nowMs?: () => number
  readonly bundled?: unknown
}

class Invalid extends Error {}
function fail(): never {
  throw new Invalid("invalid model manifest")
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) fail()
  return value
}
function strOpt(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key]
  if (value === undefined) return undefined
  if (typeof value !== "string") fail()
  return value
}
function semver(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string" || !/^\d+\.\d+\.\d+$/.test(value)) fail()
  return value
}
function cmpSemver(a: string, b: string): number {
  const left = a.split(".").map(Number)
  const right = b.split(".").map(Number)
  for (let i = 0; i < 3; i += 1) {
    const delta = (left[i] as number) - (right[i] as number)
    if (delta !== 0) return delta
  }
  return 0
}
function checkMap(value: unknown, ok: (entry: unknown) => boolean): void {
  if (value === undefined) return
  for (const entry of Object.values(record(value))) if (!ok(entry)) fail()
}
function parseClaudeAdapter(value: unknown): ClaudeCodeAdapter | undefined {
  if (value === undefined) return undefined
  const raw = record(value)
  checkMap(raw["effortMap"], (v) => v === null || typeof v === "string")
  checkMap(raw["modelSuffixes"], isRecord)
  checkMap(raw["contextWindowTokens"], (v) => typeof v === "number" && Number.isFinite(v))
  const min = semver(raw["minVersion"])
  const max = semver(raw["maxVersionExclusive"])
  if (min !== undefined && max !== undefined && cmpSemver(min, max) >= 0) fail()
  const fixed = raw["fixedContextWindowTokens"]
  if (fixed !== undefined && (typeof fixed !== "number" || !Number.isFinite(fixed))) fail()
  return {
    ...(min === undefined ? {} : { minVersion: min }),
    ...(max === undefined ? {} : { maxVersionExclusive: max }),
    ...(typeof fixed === "number" ? { fixedContextWindowTokens: fixed } : {}),
  }
}
function parseAdapter(value: unknown): ManifestAdapter | undefined {
  if (value === undefined) return undefined
  const raw = record(value)
  const claudeCode = parseClaudeAdapter(raw["claudeCode"])
  let codex: ManifestAdapter["codex"]
  if (raw["codex"] !== undefined) {
    const min = semver(record(raw["codex"])["minVersion"])
    codex = min === undefined ? {} : { minVersion: min }
  }
  return {
    ...(claudeCode === undefined ? {} : { claudeCode }),
    ...(codex === undefined ? {} : { codex }),
  }
}
function parseChoice(value: unknown): ModelOptionChoice | undefined {
  if (!isRecord(value) || typeof value["id"] !== "string" || typeof value["label"] !== "string")
    return undefined
  return {
    id: value["id"],
    label: value["label"],
    ...(typeof value["description"] === "string" ? { description: value["description"] } : {}),
    ...(value["isDefault"] === true ? { isDefault: true } : {}),
  }
}
function parseDescriptor(value: unknown): ManifestDescriptorRef | undefined {
  if (!isRecord(value) || typeof value["id"] !== "string" || typeof value["type"] !== "string")
    return undefined
  const options = Array.isArray(value["options"])
    ? value["options"].flatMap((entry) => parseChoice(entry) ?? [])
    : []
  const injected = Array.isArray(value["promptInjectedValues"])
    ? value["promptInjectedValues"].filter((entry) => typeof entry === "string")
    : []
  return {
    id: value["id"],
    type: value["type"],
    ...(options.length === 0 ? {} : { options }),
    ...(injected.length === 0 ? {} : { promptInjectedValues: injected }),
  }
}
function parseProfile(value: unknown): ManifestProfile {
  const raw = record(value)
  const parsed: {
    optionDescriptors?: ManifestDescriptorRef[]
    effort?: boolean
    fastMode?: boolean
  } = {}
  if (raw["capabilities"] !== undefined) {
    const caps = record(raw["capabilities"])
    if (caps["optionDescriptors"] !== undefined) {
      if (!Array.isArray(caps["optionDescriptors"])) fail()
      parsed.optionDescriptors = (caps["optionDescriptors"] as unknown[]).flatMap((entry) => {
        const descriptor = parseDescriptor(entry)
        return descriptor === undefined ? [] : [descriptor]
      })
    }
    if (caps["effort"] === true) parsed.effort = true
    if (caps["fastMode"] === true) parsed.fastMode = true
  }
  const adapter = parseAdapter(raw["adapter"])
  return {
    ...(raw["capabilities"] === undefined ? {} : { capabilities: parsed }),
    ...(adapter === undefined ? {} : { adapter }),
  }
}
function parseSection(value: unknown): ManifestProviderSection {
  const raw = record(value)
  const profiles: Record<string, ManifestProfile> = {}
  if (raw["profiles"] !== undefined) {
    for (const [name, profile] of Object.entries(record(raw["profiles"])))
      profiles[name] = parseProfile(profile)
  }
  const chat = raw["defaults"] === undefined ? undefined : strOpt(record(raw["defaults"]), "chat")
  if (!Array.isArray(raw["models"])) fail()
  const seen = new Set<string>()
  const models: ManifestModelEntry[] = (raw["models"] as unknown[]).map((entry) => {
    const model = record(entry)
    const slug = strOpt(model, "slug")?.trim() ?? ""
    if (slug === "" || seen.has(slug)) fail()
    seen.add(slug)
    const name = strOpt(model, "name")
    if (name === undefined) fail()
    if (model["status"] !== "current" && model["status"] !== "legacy") fail()
    const profile = strOpt(model, "profile")
    if (profile !== undefined && !(profile in profiles)) fail()
    let aliases: string[] | undefined
    if (model["aliases"] !== undefined) {
      if (!Array.isArray(model["aliases"]) || model["aliases"].some((a) => typeof a !== "string"))
        fail()
      aliases = model["aliases"] as string[]
    }
    const adapter = parseAdapter(model["adapter"])
    const shortName = strOpt(model, "shortName")
    strOpt(model, "subProvider")
    const releasedAt = strOpt(model, "releasedAt")
    return {
      slug,
      name,
      ...(shortName === undefined ? {} : { shortName }),
      ...(aliases === undefined ? {} : { aliases }),
      status: model["status"] as "current" | "legacy",
      ...(releasedAt === undefined ? {} : { releasedAt }),
      ...(profile === undefined ? {} : { profile }),
      ...(adapter === undefined ? {} : { adapter }),
    }
  })
  if (chat !== undefined && !seen.has(chat)) fail()
  return { ...(chat === undefined ? {} : { defaults: { chat } }), profiles, models }
}
export function parseModelManifest(input: unknown): ModelManifest | undefined {
  try {
    const raw = record(input)
    if (raw["version"] !== 1) fail()
    let updatedAtMs = 0
    if (raw["updatedAt"] !== undefined) {
      if (typeof raw["updatedAt"] !== "string") fail()
      updatedAtMs = Date.parse(raw["updatedAt"])
      if (Number.isNaN(updatedAtMs)) fail()
    }
    const providers = record(raw["providers"])
    const parsed: { claudeAgent?: ManifestProviderSection; codex?: ManifestProviderSection } = {}
    if (providers["claudeAgent"] !== undefined)
      parsed.claudeAgent = parseSection(providers["claudeAgent"])
    if (providers["codex"] !== undefined) parsed.codex = parseSection(providers["codex"])
    return { version: 1, updatedAtMs, providers: parsed }
  } catch (error) {
    if (error instanceof Invalid) return undefined
    throw error
  }
}
export function manifestProviderKey(providerId: "claude" | "codex"): "claudeAgent" | "codex" {
  return providerId === "claude" ? "claudeAgent" : "codex"
}
const EMPTY_MANIFEST: ModelManifest = { version: 1, updatedAtMs: 0, providers: {} }
export function createModelManifestSource(
  options: ModelManifestSourceOptions = {},
): ModelManifestSource {
  const env = options.env ?? process.env
  const nowMs = options.nowMs ?? (() => Date.now())
  const fetchFn: ModelManifestFetch =
    options.fetchFn ?? ((url, init) => fetch(url, init as RequestInit))
  const timeoutMs = MODEL_MANIFEST_TIMEOUT_MS
  const dataDir = options.dataDir ?? env["AIVORA_DATA_DIR"]?.trim()
  let current: ModelManifest = parseModelManifest(options.bundled ?? bundledJson) ?? EMPTY_MANIFEST
  let cacheLoaded = false
  let lastAttemptAtMs: number | undefined
  let lastAttemptOk = false
  let inFlight: Promise<void> | undefined
  const listeners = new Set<(manifest: ModelManifest) => void>()
  const cacheFile = (): string | undefined =>
    dataDir ? join(dataDir, "model-catalog", "manifest.json") : undefined
  function loadCacheOnce(): void {
    if (cacheLoaded) return
    cacheLoaded = true
    const file = cacheFile()
    if (file === undefined) return
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
      if (!isRecord(parsed)) return
      const stored = parsed["manifest"]
      const readable =
        isRecord(stored) &&
        stored["updatedAt"] === undefined &&
        typeof stored["updatedAtMs"] === "number" &&
        Number.isFinite(stored["updatedAtMs"])
          ? { ...stored, updatedAt: new Date(stored["updatedAtMs"]).toISOString() }
          : stored
      const cached = parseModelManifest(readable)
      if (cached !== undefined && cached.updatedAtMs >= current.updatedAtMs) current = cached
    } catch {}
  }
  function writeCache(): void {
    const file = cacheFile()
    if (file === undefined) return
    const temporary = `${file}.${process.pid}.tmp`
    try {
      mkdirSync(join(file, ".."), { recursive: true })
      writeFileSync(
        temporary,
        `${JSON.stringify({ fetchedAtMs: nowMs(), manifest: current }, null, 2)}\n`,
      )
      renameSync(temporary, file)
    } catch {
      try {
        rmSync(temporary, { force: true })
      } catch {}
    }
  }
  async function download(signal: AbortSignal): Promise<ModelManifest> {
    const override = env["AIVORA_MODEL_MANIFEST_URL"]?.trim()
    if (override && !override.startsWith("https://")) fail()
    let url = override || MODEL_MANIFEST_URL
    for (let hop = 0; hop <= 5; hop += 1) {
      const response = await fetchFn(url, {
        signal,
        headers: { "user-agent": "aivora", accept: "application/json" },
        redirect: "manual",
        credentials: "omit",
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location")
        if (!location) fail()
        const next = new URL(location, url)
        if (next.protocol !== "https:") fail()
        url = next.href
        continue
      }
      if (response.status < 200 || response.status >= 300) fail()
      const declared = Number(response.headers.get("content-length"))
      if (Number.isFinite(declared) && declared > MODEL_MANIFEST_MAX_BYTES) fail()
      const text = await response.text()
      if (new TextEncoder().encode(text).byteLength > MODEL_MANIFEST_MAX_BYTES) fail()
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        fail()
      }
      const manifest = parseModelManifest(parsed)
      if (manifest === undefined) fail()
      return manifest
    }
    return fail()
  }
  function shouldFetch(mode: ModelManifestRefreshMode, now: number): boolean {
    if (mode === "force") return true
    if (lastAttemptAtMs === undefined) return true
    if (!lastAttemptOk) return now - lastAttemptAtMs >= MODEL_MANIFEST_FAILURE_TTL_MS
    return (
      now - lastAttemptAtMs >=
      (mode === "onDemand" ? MODEL_MANIFEST_ON_DEMAND_TTL_MS : MODEL_MANIFEST_BACKGROUND_TTL_MS)
    )
  }
  return {
    current() {
      loadCacheOnce()
      return current
    },
    refresh(mode: ModelManifestRefreshMode = "background") {
      loadCacheOnce()
      if (env["AIVORA_DISABLE_MODEL_MANIFEST_FETCH"]?.trim() === "1") return Promise.resolve()
      if (inFlight !== undefined) return inFlight
      if (!shouldFetch(mode, nowMs())) return Promise.resolve()
      lastAttemptAtMs = nowMs()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      const attempt = (async () => {
        try {
          const manifest = await download(controller.signal)
          if (manifest.updatedAtMs < current.updatedAtMs) fail()
          const changed = JSON.stringify(manifest) !== JSON.stringify(current)
          current = manifest
          lastAttemptOk = true
          writeCache()
          if (changed)
            for (const listener of listeners) {
              try {
                listener(current)
              } catch {}
            }
        } catch {
          lastAttemptOk = false
        } finally {
          clearTimeout(timer)
        }
      })()
      inFlight = attempt.finally(() => {
        inFlight = undefined
      })
      return inFlight
    },
    onChange(listener) {
      listeners.add(listener)
    },
  }
}
