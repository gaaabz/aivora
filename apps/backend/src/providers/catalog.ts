import type {
  ModelOptionChoice,
  ModelOptionDescriptor,
  ProviderModel,
  RuntimeMode,
  SelectModelOptionDescriptor,
} from "@aivora/contracts"
import bundledJson from "./model-catalog.bundled.json" with { type: "json" }
import { composeProviderModels } from "./model-composition.ts"
import {
  type ManifestProviderSection,
  type ModelManifest,
  manifestProviderKey,
  parseModelManifest,
} from "./model-manifest.ts"
import providerManifest from "./provider-manifest.json" with { type: "json" }

export type DetectedProviderId = "claude" | "codex"

export const DETECTED_PROVIDER_IDS: readonly DetectedProviderId[] = ["claude", "codex"]

interface ManifestModel {
  readonly slug: string
  readonly name: string
  readonly effort?: boolean
  readonly fastMode?: boolean
  readonly minVersion?: string
  readonly legacy?: boolean
}

export interface ManifestEffort {
  readonly id: string
  readonly label: string
  readonly options: readonly ModelOptionChoice[]
  readonly promptInjectedValues?: readonly string[]
}

export interface ProviderManifestEntry {
  readonly displayName: string
  readonly cliName: string
  readonly binary: string
  readonly versions: Readonly<Partial<Record<VersionBand | "recommended", string>>>
  readonly unauthenticatedMessage: string
  readonly defaultModel: string
  readonly contextWindowTokens?: number
  readonly supportedRuntimeModes: readonly RuntimeMode[]
  readonly reportsContextWindow: boolean
  readonly effort?: ManifestEffort
  readonly models: readonly ManifestModel[]
}

export type VersionBand = "supported" | "graceful" | "unsupported" | "broken"

interface RetainedEntry {
  readonly displayName: string
  readonly cliName: string
  readonly binary: string
  readonly versions: Readonly<Partial<Record<VersionBand | "recommended", string>>>
  readonly unauthenticatedMessage: string
  readonly supportedRuntimeModes: readonly RuntimeMode[]
  readonly reportsContextWindow: boolean
  readonly effort?: ManifestEffort
}

const EMPTY_MANIFEST: ModelManifest = { version: 1, updatedAtMs: 0, providers: {} }

export const BUNDLED_MODEL_MANIFEST: ModelManifest =
  parseModelManifest(bundledJson) ?? EMPTY_MANIFEST

const RETAINED = providerManifest as unknown as Readonly<Record<DetectedProviderId, RetainedEntry>>

export function sectionOf(
  manifest: ModelManifest,
  providerId: DetectedProviderId,
): ManifestProviderSection | undefined {
  const key = manifestProviderKey(providerId)
  return manifest.providers[key] ?? BUNDLED_MODEL_MANIFEST.providers[key]
}

function deriveModels(section: ManifestProviderSection | undefined): ManifestModel[] {
  if (section === undefined) return []
  return section.models.map((model) => {
    const profile = model.profile === undefined ? undefined : section.profiles[model.profile]
    const descriptors = profile?.capabilities?.optionDescriptors ?? []
    const effort =
      profile?.capabilities?.effort === true ||
      descriptors.some((descriptor) => descriptor.type === "select" && descriptor.id === "effort")
    const fastMode =
      profile?.capabilities?.fastMode === true ||
      descriptors.some(
        (descriptor) => descriptor.type === "boolean" && descriptor.id === "fastMode",
      )
    const minVersion = model.adapter?.claudeCode?.minVersion ?? model.adapter?.codex?.minVersion
    return {
      slug: model.slug,
      name: model.name,
      ...(effort ? { effort: true } : {}),
      ...(fastMode ? { fastMode: true } : {}),
      ...(minVersion === undefined ? {} : { minVersion }),
      ...(model.status === "legacy" ? { legacy: true } : {}),
    }
  })
}

function entryFor(providerId: DetectedProviderId, manifest: ModelManifest): ProviderManifestEntry {
  const retained = RETAINED[providerId]
  const section = sectionOf(manifest, providerId)
  const models = deriveModels(section)
  const contextWindowTokens = Object.values(section?.profiles ?? {}).find(
    (profile) => profile.adapter?.claudeCode?.fixedContextWindowTokens !== undefined,
  )?.adapter?.claudeCode?.fixedContextWindowTokens
  return {
    ...retained,
    defaultModel: section?.defaults?.chat ?? models.find((model) => !model.legacy)?.slug ?? "",
    ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
    models,
  }
}

export const PROVIDER_MANIFEST: Readonly<Record<DetectedProviderId, ProviderManifestEntry>> = {
  claude: entryFor("claude", BUNDLED_MODEL_MANIFEST),
  codex: entryFor("codex", BUNDLED_MODEL_MANIFEST),
}

export const FAST_MODE_OPTION_ID = "fastMode"
export const DEFAULT_EFFORT_CHOICE_ID = "default"

export interface ReportedModel {
  readonly slug: string
  readonly name?: string
  readonly efforts?: readonly string[]
  readonly optionDescriptors?: readonly ModelOptionDescriptor[]
  readonly resolvedModel?: string
  readonly supportsEffort?: boolean
  readonly isDefault?: boolean
}

export function effortDescriptors(effort: ManifestEffort): readonly ModelOptionDescriptor[] {
  const ultracode = effort.options.find((option) => option.id === "ultracode")
  if (ultracode === undefined) return [effortDescriptor(effort)]
  const byDefault = ultracode.isDefault === true
  const hasXhigh = effort.options.some((option) => option.id === "xhigh")
  const options = effort.options.flatMap((option): ModelOptionChoice[] => {
    if (option.id === "ultracode") {
      return hasXhigh
        ? []
        : [{ id: "xhigh", label: "Extra High", ...(byDefault ? { isDefault: true } : {}) }]
    }
    return [byDefault && option.id === "xhigh" ? { ...option, isDefault: true } : option]
  })
  return [
    effortDescriptor({ ...effort, options }),
    {
      type: "boolean",
      id: "ultracode",
      label: "Ultracode",
      ...(byDefault ? { currentValue: true } : {}),
    },
  ]
}

function effortDescriptor(effort: ManifestEffort): SelectModelOptionDescriptor {
  const fallback = effort.options.find((option) => option.isDefault)?.id
  return {
    type: "select",
    id: effort.id,
    label: effort.label,
    options: effort.options,
    ...(fallback === undefined ? {} : { currentValue: fallback }),
    ...(effort.promptInjectedValues === undefined
      ? {}
      : { promptInjectedValues: effort.promptInjectedValues }),
  }
}

export function normalizeModelSlug(slug: string): string {
  return slug.trim().replace(/\[[^\]]*\]$/, "")
}

export function buildModelCatalog(
  providerId: DetectedProviderId,
  version: string | null,
  reported: readonly ReportedModel[] | undefined,
  manifest: ModelManifest = BUNDLED_MODEL_MANIFEST,
): ProviderModel[] {
  return composeProviderModels({ providerId, version, reported, manifest }).models
}

export function manifestContextWindowTokens(
  manifest: ModelManifest,
  providerId: DetectedProviderId,
  slug: string,
): number | undefined {
  const section = sectionOf(manifest, providerId)
  if (section === undefined) return undefined
  const bare = normalizeModelSlug(slug)
  const model =
    section.models.find((entry) => entry.slug === bare) ??
    section.models.find((entry) => entry.aliases?.includes(bare) === true)
  if (model === undefined) return undefined
  const profile = model.profile === undefined ? undefined : section.profiles[model.profile]
  return (
    profile?.adapter?.claudeCode?.fixedContextWindowTokens ??
    model.adapter?.claudeCode?.fixedContextWindowTokens
  )
}
