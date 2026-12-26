import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type {
  ModelOptionChoice,
  ModelOptionDescriptor,
  ModelUpdateRequired,
  ProviderModel,
} from "@aivora/contracts"
import {
  BUNDLED_MODEL_MANIFEST,
  DEFAULT_EFFORT_CHOICE_ID,
  type DetectedProviderId,
  effortDescriptors,
  FAST_MODE_OPTION_ID,
  normalizeModelSlug,
  PROVIDER_MANIFEST,
  type ProviderManifestEntry,
  type ReportedModel,
  sectionOf,
} from "./catalog.ts"
import type {
  ManifestModelEntry,
  ManifestProfile,
  ManifestProviderSection,
  ModelManifest,
} from "./model-manifest.ts"
import { compareVersions } from "./probe-cli.ts"

export interface ComposeCustomModel {
  readonly slug: string
  readonly name: string
}

export interface ComposeProviderModelsInput {
  readonly providerId: DetectedProviderId
  readonly version: string | null
  readonly reported: readonly ReportedModel[] | undefined
  readonly customModels?: readonly ComposeCustomModel[]
  readonly manifest?: ModelManifest
  readonly nowMs?: number
}

export interface ComposedProviderModels {
  readonly models: ProviderModel[]
  readonly modelsUpdateRequired: readonly ModelUpdateRequired[]
  readonly updateMessage?: string
  readonly discoveryOk: boolean
}

const NEW_BADGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const VARIANT_TOKENS = new Set([
  "mini",
  "nano",
  "codex",
  "turbo",
  "preview",
  "small",
  "medium",
  "large",
])
const STATIC_EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function slugKey(slug: string): string {
  return normalizeModelSlug(slug).toLowerCase()
}

export function modelFamily(slug: string): string {
  const parts = slug
    .toLowerCase()
    .split("-")
    .filter((part) => part !== "")
  while (parts.length > 1 && VARIANT_TOKENS.has(parts[parts.length - 1] as string)) {
    parts.pop()
  }
  return parts.join("-")
}

function minVersionOf(model: ManifestModelEntry): string | undefined {
  return model.adapter?.claudeCode?.minVersion ?? model.adapter?.codex?.minVersion
}

function maxVersionOf(model: ManifestModelEntry): string | undefined {
  return model.adapter?.claudeCode?.maxVersionExclusive
}

function satisfiesVersion(
  version: string | null,
  minVersion: string | undefined,
  maxVersionExclusive: string | undefined,
): boolean {
  if (minVersion === undefined && maxVersionExclusive === undefined) return true
  if (version === null) return false
  if (minVersion !== undefined && compareVersions(version, minVersion) < 0) return false
  if (maxVersionExclusive !== undefined && compareVersions(version, maxVersionExclusive) >= 0)
    return false
  return true
}

function profileOf(
  section: ManifestProviderSection | undefined,
  model: ManifestModelEntry,
): ManifestProfile | undefined {
  return model.profile === undefined || section === undefined
    ? undefined
    : section.profiles[model.profile]
}

function descriptorsForProfile(
  entry: ProviderManifestEntry,
  profile: ManifestProfile | undefined,
): ModelOptionDescriptor[] {
  const descriptors: ModelOptionDescriptor[] = []
  const refs = profile?.capabilities?.optionDescriptors ?? []
  const declared = refs.find(
    (descriptor) => descriptor.type === "select" && descriptor.id === "effort",
  )
  const effort = profile?.capabilities?.effort === true || declared !== undefined
  const fastMode =
    profile?.capabilities?.fastMode === true ||
    refs.some(
      (descriptor) => descriptor.type === "boolean" && descriptor.id === FAST_MODE_OPTION_ID,
    )
  if (effort && entry.effort !== undefined) {
    const { id, label } = entry.effort
    const { options, promptInjectedValues } = declared ?? {}
    descriptors.push(
      ...effortDescriptors(
        options === undefined
          ? entry.effort
          : {
              id,
              label,
              options,
              ...(promptInjectedValues === undefined ? {} : { promptInjectedValues }),
            },
      ),
    )
  }
  if (fastMode) descriptors.push({ type: "boolean", id: FAST_MODE_OPTION_ID, label: "Fast Mode" })
  return descriptors
}

function isNewBadge(model: ManifestModelEntry, nowMs: number): boolean {
  if (model.status !== "current" || model.releasedAt === undefined) return false
  const releasedAtMs = Date.parse(model.releasedAt)
  return (
    !Number.isNaN(releasedAtMs) &&
    releasedAtMs <= nowMs &&
    nowMs - releasedAtMs < NEW_BADGE_WINDOW_MS
  )
}

function catalogModel(
  entry: ProviderManifestEntry,
  section: ManifestProviderSection | undefined,
  model: ManifestModelEntry,
  nowMs: number,
): ProviderModel {
  const profile = profileOf(section, model)
  const contextWindowTokens = profile?.adapter?.claudeCode?.fixedContextWindowTokens
  return {
    slug: model.slug,
    name: model.name,
    optionDescriptors: descriptorsForProfile(entry, profile),
    ...(model.shortName === undefined ? {} : { shortName: model.shortName }),
    ...(model.aliases !== undefined && model.aliases.length > 0
      ? { aliases: [...model.aliases] }
      : {}),
    ...(isNewBadge(model, nowMs) ? { badge: "new" as const } : {}),
    ...(model.status === "legacy" ? { isLegacy: true } : {}),
    ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
  }
}

function reportedEffortDescriptor(
  entry: ProviderManifestEntry,
  levels: readonly string[],
): ModelOptionDescriptor {
  const known = new Map<string, string>()
  for (const option of entry.effort?.options ?? []) known.set(option.id, option.label)
  const seen = new Set<string>([DEFAULT_EFFORT_CHOICE_ID])
  const choices: ModelOptionChoice[] = [
    { id: DEFAULT_EFFORT_CHOICE_ID, label: "Default", isDefault: true },
  ]
  for (const level of levels) {
    if (seen.has(level)) continue
    seen.add(level)
    choices.push({
      id: level,
      label: known.get(level) ?? STATIC_EFFORT_LABELS[level] ?? level,
    })
  }
  return {
    type: "select",
    id: entry.effort?.id ?? "effort",
    label: entry.effort?.label ?? "Reasoning",
    options: choices,
    currentValue: DEFAULT_EFFORT_CHOICE_ID,
  }
}

function declaresEffort(model: ReportedModel): boolean {
  return model.supportsEffort === true && (model.efforts ?? []).length > 0
}

function normalizeCustoms(customs: readonly ComposeCustomModel[]): readonly ComposeCustomModel[] {
  const seen = new Set<string>()
  const normalized: ComposeCustomModel[] = []
  for (const custom of customs) {
    const slug = custom.slug.trim()
    if (slug === "" || seen.has(slug)) continue
    seen.add(slug)
    const name = custom.name.trim()
    normalized.push({ slug, name: name === "" ? slug : name })
  }
  return normalized
}

export function applyCustomModels(
  models: readonly ProviderModel[],
  customs: readonly ComposeCustomModel[],
  inheritDescriptorsFromFirst: boolean,
): ProviderModel[] {
  const normalized = normalizeCustoms(customs)
  if (normalized.length === 0) return [...models]
  const bySlug = new Map(normalized.map((custom) => [custom.slug, custom]))
  const customSlugs = new Set(normalized.map((custom) => custom.slug))
  const renamed = models.map((model) => {
    const hit = bySlug.get(model.slug)
    let next: ProviderModel = model
    if (hit !== undefined) {
      next = { ...model, name: hit.name, shortName: undefined }
    }
    if (next.aliases !== undefined) {
      const aliases = next.aliases.filter((alias) => !customSlugs.has(alias))
      if (aliases.length !== next.aliases.length) {
        next = { ...next, aliases: aliases.length === 0 ? undefined : aliases }
      }
    }
    return next
  })
  const listed = new Set(models.map((model) => model.slug))
  const inherited = inheritDescriptorsFromFirst ? (models[0]?.optionDescriptors ?? []) : []
  const appended = normalized
    .filter((custom) => !listed.has(custom.slug))
    .map(
      (custom): ProviderModel => ({
        slug: custom.slug,
        name: custom.name,
        optionDescriptors: inherited,
        isCustom: true,
      }),
    )
  return [...renamed, ...appended]
}

function omitDefault(model: ProviderModel): ProviderModel {
  return { ...model, isDefault: undefined }
}

function markDefaultAt(models: readonly ProviderModel[], at: number): ProviderModel[] {
  return models.map((model, index) => {
    if (index === at) return { ...model, isDefault: true }
    return model.isDefault === true ? omitDefault(model) : model
  })
}

function markClaudeDefault(
  models: readonly ProviderModel[],
  defaultsChat: string | undefined,
): ProviderModel[] {
  const wanted = defaultsChat === undefined ? -1 : models.findIndex((m) => m.slug === defaultsChat)
  const at = wanted >= 0 ? wanted : models.findIndex((model) => model.isCustom !== true)
  return at < 0 ? [...models] : markDefaultAt(models, at)
}

function markExactDefault(
  models: readonly ProviderModel[],
  defaultsChat: string | undefined,
): ProviderModel[] {
  if (defaultsChat === undefined) return [...models]
  const at = models.findIndex((model) => model.slug === defaultsChat)
  return at < 0 ? [...models] : markDefaultAt(models, at)
}

function updateEntries(
  section: ManifestProviderSection | undefined,
  version: string | null,
): readonly ModelUpdateRequired[] {
  if (section === undefined) return []
  return section.models.flatMap((model) => {
    if (model.status !== "current") return []
    const minVersion = minVersionOf(model)
    if (minVersion === undefined) return []
    if (version !== null && compareVersions(version, minVersion) >= 0) return []
    return [{ slug: model.slug, name: model.name, minVersion }]
  })
}

function updateMessageOf(
  entries: readonly ModelUpdateRequired[],
  cliName: string,
  version: string | null,
): string | undefined {
  if (entries.length === 0 || version === null) return undefined
  let chosen = entries[0] as ModelUpdateRequired
  for (const entry of entries) {
    if (compareVersions(entry.minVersion, chosen.minVersion) < 0) chosen = entry
  }
  return `${cliName} v${version} es demasiado antiguo para ${chosen.name}. Actualiza a v${chosen.minVersion} o superior.`
}

function composeClaude(
  entry: ProviderManifestEntry,
  section: ManifestProviderSection | undefined,
  version: string | null,
  reported: readonly ReportedModel[],
  customs: readonly ComposeCustomModel[],
  nowMs: number,
): ProviderModel[] {
  const included = (section?.models ?? []).filter((model) =>
    satisfiesVersion(version, minVersionOf(model), maxVersionOf(model)),
  )
  const models = included.map((model) => catalogModel(entry, section, model, nowMs))
  const known = new Set<string>()
  for (const model of section?.models ?? []) {
    known.add(slugKey(model.slug))
    for (const alias of model.aliases ?? []) known.add(slugKey(alias))
  }
  const customKeys = new Set(normalizeCustoms(customs).map((custom) => slugKey(custom.slug)))
  const appended = new Set<string>()
  for (const item of reported) {
    if (item.slug.trim() === "") continue
    if (slugKey(item.slug) === DEFAULT_EFFORT_CHOICE_ID) continue
    const keys = [slugKey(item.slug)]
    if (item.resolvedModel !== undefined && item.resolvedModel.trim() !== "") {
      keys.push(slugKey(item.resolvedModel))
    }
    if (keys.some((key) => known.has(key) || customKeys.has(key) || appended.has(key))) continue
    for (const key of keys) appended.add(key)
    const slug = normalizeModelSlug(item.slug)
    const name = item.name?.trim() ? item.name.trim() : slug
    const optionDescriptors =
      item.optionDescriptors ??
      (declaresEffort(item) ? [reportedEffortDescriptor(entry, item.efforts ?? [])] : [])
    models.push({ slug, name, optionDescriptors })
  }
  return markClaudeDefault(applyCustomModels(models, customs, false), section?.defaults?.chat)
}

function codexFallback(
  entry: ProviderManifestEntry,
  section: ManifestProviderSection | undefined,
  version: string | null,
  customs: readonly ComposeCustomModel[],
  nowMs: number,
): ProviderModel[] {
  const models = (section?.models ?? [])
    .filter(
      (model) =>
        model.status === "current" && satisfiesVersion(version, minVersionOf(model), undefined),
    )
    .map((model) => catalogModel(entry, section, model, nowMs))
  return markExactDefault(applyCustomModels(models, customs, true), entry.defaultModel)
}

function composeCodexDiscovered(
  section: ManifestProviderSection | undefined,
  reported: readonly ReportedModel[],
  customs: readonly ComposeCustomModel[],
  nowMs: number,
): ProviderModel[] {
  const legacySlugs = new Set<string>()
  const legacyFamilies = new Set<string>()
  const catalogBySlug = new Map<string, ManifestModelEntry>()
  for (const model of section?.models ?? []) {
    catalogBySlug.set(model.slug, model)
    if (model.status !== "legacy") continue
    legacySlugs.add(model.slug)
    legacyFamilies.add(modelFamily(model.slug))
  }
  const seen = new Set<string>()
  const models: ProviderModel[] = []
  for (const item of reported) {
    if (item.slug === "" || seen.has(item.slug)) continue
    seen.add(item.slug)
    const name = item.name?.trim() ? item.name.trim() : item.slug
    const legacy = legacySlugs.has(item.slug) || legacyFamilies.has(modelFamily(item.slug))
    const catalog = catalogBySlug.get(item.slug)
    const contextWindowTokens =
      catalog === undefined
        ? undefined
        : profileOf(section, catalog)?.adapter?.claudeCode?.fixedContextWindowTokens
    models.push({
      slug: item.slug,
      name,
      optionDescriptors: item.optionDescriptors ?? [],
      ...(item.isDefault === true ? { isDefault: true } : {}),
      ...(legacy ? { isLegacy: true } : {}),
      ...(catalog?.shortName === undefined ? {} : { shortName: catalog.shortName }),
      ...(catalog?.aliases !== undefined && catalog.aliases.length > 0
        ? { aliases: [...catalog.aliases] }
        : {}),
      ...(catalog !== undefined && isNewBadge(catalog, nowMs) ? { badge: "new" as const } : {}),
      ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
    })
  }
  const composed = applyCustomModels(models, customs, true)
  return composed.some((model) => model.isDefault === true)
    ? composed
    : markExactDefault(composed, section?.defaults?.chat)
}

export function composeProviderModels(input: ComposeProviderModelsInput): ComposedProviderModels {
  const manifest = input.manifest ?? BUNDLED_MODEL_MANIFEST
  const section = sectionOf(manifest, input.providerId)
  const entry = PROVIDER_MANIFEST[input.providerId]
  const nowMs = input.nowMs ?? Date.now()
  const customs = input.customModels ?? []
  const updates = updateEntries(section, input.version)
  const message = updateMessageOf(updates, entry.cliName, input.version)
  const discoveryOk = input.reported !== undefined
  let models: ProviderModel[]
  if (input.providerId === "claude") {
    models = composeClaude(entry, section, input.version, input.reported ?? [], customs, nowMs)
  } else if (discoveryOk) {
    models = composeCodexDiscovered(section, input.reported ?? [], customs, nowMs)
    if (models.length === 0) {
      const fallback = codexFallback(entry, section, input.version, customs, nowMs)
      if (fallback.length > 0) models = fallback
    }
  } else {
    models = codexFallback(entry, section, input.version, customs, nowMs)
  }
  return {
    models,
    modelsUpdateRequired: updates,
    ...(message === undefined ? {} : { updateMessage: message }),
    discoveryOk,
  }
}

export function lastGoodFile(dataDir: string, providerId: string): string {
  return join(dataDir, "model-catalog", "last-good", `${providerId}.json`)
}

export function deleteLastGood(dataDir: string | undefined, providerId: string): void {
  if (dataDir === undefined) return
  try {
    rmSync(lastGoodFile(dataDir, providerId), { force: true })
  } catch {}
}

export function writeLastGood(
  dataDir: string | undefined,
  providerId: string,
  enabled: boolean,
  models: readonly ProviderModel[],
): void {
  if (dataDir === undefined) return
  const file = lastGoodFile(dataDir, providerId)
  const temporary = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(temporary, `${JSON.stringify({ enabled, models }, null, 2)}\n`)
    renameSync(temporary, file)
  } catch {
    try {
      rmSync(temporary, { force: true })
    } catch {}
  }
}

function isValidStoredModel(value: unknown): value is ProviderModel {
  return (
    isRecord(value) &&
    typeof value.slug === "string" &&
    value.slug !== "" &&
    typeof value.name === "string" &&
    Array.isArray(value.optionDescriptors)
  )
}

export function readLastGood(
  dataDir: string | undefined,
  providerId: string,
  enabled: boolean,
): ProviderModel[] | undefined {
  if (dataDir === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(lastGoodFile(dataDir, providerId), "utf8"))
    if (!isRecord(parsed) || parsed.enabled !== enabled || !Array.isArray(parsed.models)) {
      return undefined
    }
    const models = parsed.models.filter(isValidStoredModel)
    return models.length === 0 ? undefined : models
  } catch {
    return undefined
  }
}
