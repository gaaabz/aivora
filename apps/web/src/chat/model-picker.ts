import {
  type InteractionMode,
  type ModelOptionValue,
  type ProviderId,
  type ProviderModel,
  type ProviderStatus,
  type RuntimeMode,
  validAccentColor,
} from "@aivora/contracts"

import { keptOptions, shortModelName } from "./model-options"

export {
  type GlobalPickerKey,
  globalPickerKey,
  nextProvider,
  type PickerKeyAction,
  type PickerKeyEvent,
  pickerKeyAction,
  type SearchKeyEvent,
  SHORTCUT_COUNT,
  searchKeyAction,
} from "./model-picker-keys"

import { DEFAULT_RUNTIME_MODE, resolveRuntimeMode } from "./runtime-modes"

export interface ChatSelection {
  readonly providerId: ProviderId
  readonly instanceId?: string
  readonly continuationKey?: string
  readonly model: string
  readonly options: readonly ModelOptionValue[]
  readonly runtimeMode: RuntimeMode
  readonly interactionMode: InteractionMode
  readonly chosen?: boolean
}

export type ModelTabId = "fav" | ProviderId

export interface PickerTab {
  readonly id: ModelTabId
  readonly label: string
  readonly disabled: boolean
  readonly dimmed: boolean
  readonly tooltip: string
  readonly notice?: string
}

export interface PickerModel {
  readonly provider: ProviderId
  readonly instanceId: string
  readonly instanceName: string
  readonly accentColor?: string
  readonly badgeLabel?: string
  readonly badgeColor?: string
  readonly badgeTextColor?: string
  readonly deleted?: boolean
  readonly locked?: boolean
  readonly slug: string
  readonly name: string
  readonly shortName?: string
  readonly aliases?: readonly string[]
  readonly badge?: "new"
  readonly isDefault?: boolean
  readonly isCustom?: boolean
  readonly isLegacy?: boolean
  readonly disabled?: boolean
  readonly requiresLabel?: string
  readonly lockedReason?: string
  readonly labels?: readonly string[]
}

export type CurrentModel = Pick<ChatSelection, "providerId" | "model" | "instanceId">

export const DEFAULT_MODELS: Readonly<Partial<Record<ProviderId, string>>> = {
  claude: "claude-opus-5-5",
}

export const NO_PROVIDER_MESSAGE =
  "No hay ningún proveedor listo: instala Claude o Codex e inicia sesión para enviar."

export const PROVIDERS_UNREADABLE_MESSAGE =
  "No se pudo consultar el estado de los proveedores. Aivora lo reintentará en unos segundos."

export const PROVIDERS_LOADING_MESSAGE = "Comprobando los proveedores…"

export interface ProviderAvailability {
  readonly usable: boolean
  readonly reason?: string
  readonly warning: boolean
}

export function providerAvailability(provider: ProviderStatus): ProviderAvailability {
  if (!provider.installed) return { usable: false, reason: "No instalado", warning: false }
  if (!provider.enabled || provider.status === "disabled") {
    return { usable: false, reason: "Desactivado", warning: false }
  }
  if (provider.status === "error") {
    const reason =
      provider.auth === "unauthenticated"
        ? "Sin sesión iniciada"
        : (provider.message ?? "No disponible")
    return { usable: false, reason, warning: false }
  }
  return { usable: true, warning: provider.status === "warning" }
}

export const PROVIDER_SWITCH_TITLE = "Empieza un chat nuevo para cambiar de proveedor"

export const PROVIDER_SWITCH_DESCRIPTION =
  "Este hilo no admite cambiar de proveedor una vez iniciado."

export const PROVIDER_SWITCH_LOCKED_REASON =
  "Este hilo no admite cambiar de proveedor una vez iniciado. Empieza un hilo nuevo para usar este modelo."

export interface ProviderSwitchWarning {
  readonly title: string
  readonly description: string
}

export const PROVIDER_SWITCH_WARNING: ProviderSwitchWarning = {
  title: PROVIDER_SWITCH_TITLE,
  description: PROVIDER_SWITCH_DESCRIPTION,
}

export interface ThreadLock {
  readonly providerId: ProviderId
  readonly instanceId: string
  readonly continuationKey: string | undefined
  readonly switchAllowed: boolean | undefined
}

export interface ThreadSwitchInput {
  readonly hasMessages: boolean
  readonly selection: ChatSelection | null
  readonly providers: readonly ProviderStatus[]
  readonly sessionSupportsSwitching?: boolean
  readonly originProviderId?: ProviderId
  readonly originInstanceId?: string
}

export function providerSwitchAllowed(input: ThreadSwitchInput): boolean | undefined {
  if (!input.hasMessages) return true
  return input.sessionSupportsSwitching
}

export function threadSwitchLock(input: ThreadSwitchInput): ThreadLock | null {
  if (!input.hasMessages || input.selection === null) return null
  if (input.originProviderId === undefined && input.originInstanceId === undefined) return null
  const selection = input.selection
  const instanceId = input.originInstanceId ?? input.originProviderId
  if (instanceId === undefined) return null
  const found = input.providers.find((provider) => provider.instanceId === instanceId)
  const providerId = input.originProviderId ?? found?.id
  if (providerId === undefined) return null
  return {
    providerId,
    instanceId,
    continuationKey:
      found?.continuationKey ??
      (instanceId === (selection.instanceId ?? selection.providerId)
        ? selection.continuationKey
        : undefined),
    switchAllowed: providerSwitchAllowed(input),
  }
}

export function instanceLocked(lock: ThreadLock | null, provider: ProviderStatus): boolean {
  if (lock === null || lock.switchAllowed !== false) return false
  if (provider.instanceId === lock.instanceId) return false
  if (lock.continuationKey === undefined) return true
  return provider.continuationKey !== lock.continuationKey
}

export function orderedInstances(providers: readonly ProviderStatus[]): readonly ProviderStatus[] {
  const drivers: ProviderId[] = []
  for (const provider of providers) {
    if (!drivers.includes(provider.id)) drivers.push(provider.id)
  }
  const ordered: ProviderStatus[] = []
  for (const driver of drivers) {
    const own = providers.filter((provider) => provider.id === driver)
    const fallback = own.filter((provider) => provider.instanceId !== driver)
    const home = own.filter((provider) => provider.instanceId === driver)
    ordered.push(...home, ...fallback)
  }
  return ordered
}

function instancesOf(
  providers: readonly ProviderStatus[],
  driverId: ProviderId,
): readonly ProviderStatus[] {
  return orderedInstances(providers.filter((provider) => provider.id === driverId))
}

export function badgeTextColor(accentColor: string): "#000000" | "#FFFFFF" {
  const hex = validAccentColor(accentColor) ?? accentColor
  const channel = (index: number): number => {
    const raw = Number.parseInt(hex.slice(index, index + 2), 16) / 255
    return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  const againstBlack = (luminance + 0.05) / 0.05
  const againstWhite = 1.05 / (luminance + 0.05)
  return againstBlack >= againstWhite ? "#000000" : "#FFFFFF"
}

export interface InstanceBadge {
  readonly label: string
  readonly color?: string
  readonly textColor?: string
}

function isEnabledInstance(provider: ProviderStatus): boolean {
  return provider.enabled && provider.status !== "disabled"
}

export function instanceBadge(
  provider: ProviderStatus,
  providers: readonly ProviderStatus[],
): InstanceBadge | undefined {
  const color = validAccentColor(provider.accentColor)
  if (color !== undefined) {
    return { label: provider.displayName, color, textColor: badgeTextColor(color) }
  }
  const own = providers.filter((candidate) => candidate.id === provider.id)
  const enabledCount = own.filter(isEnabledInstance).length
  const visible = isEnabledInstance(provider)
    ? enabledCount > 1
    : enabledCount === 0 && own.length > 1
  return visible ? { label: provider.displayName } : undefined
}

function selectable(
  providers: readonly ProviderStatus[],
  lock: ThreadLock | null,
): readonly ProviderStatus[] {
  return providers.filter(
    (provider) => providerAvailability(provider).usable && !instanceLocked(lock, provider),
  )
}

export function providerNotice(provider: ProviderStatus): string | undefined {
  const detail = provider.message?.trim()
  if (!provider.installed) return `No disponible. ${detail ?? "No instalado"}`
  if (!provider.enabled || provider.status === "disabled") return "Desactivado en ajustes"
  if (provider.status === "error") {
    const reason = provider.auth === "unauthenticated" ? "Sin sesión iniciada" : detail
    return reason === undefined ? "No disponible." : `No disponible. ${reason}`
  }
  if (provider.status === "warning") {
    return detail === undefined ? "Limitado." : `Limitado. ${detail}`
  }
  return undefined
}

export function pickerTabs(
  providers: readonly ProviderStatus[],
  lock: ThreadLock | null,
): readonly PickerTab[] {
  const open: PickerTab[] = []
  const drivers: ProviderId[] = []
  for (const provider of providers) {
    if (!drivers.includes(provider.id)) drivers.push(provider.id)
  }
  for (const driverId of drivers) {
    const own = instancesOf(providers, driverId)
    const representative = own[0]
    if (representative === undefined) continue
    const label = representative.displayName
    const locked = lock !== null && own.every((provider) => instanceLocked(lock, provider))
    const usableCount = own.filter((provider) => providerAvailability(provider).usable).length
    const notice = locked
      ? PROVIDER_SWITCH_LOCKED_REASON
      : usableCount === 0 || representative.status === "warning"
        ? providerNotice(representative)
        : undefined
    open.push({
      id: driverId,
      label,
      disabled: own.every(
        (provider) => !provider.installed || !provider.enabled || provider.status === "disabled",
      ),
      dimmed: usableCount === 0 || locked,
      tooltip: notice === undefined ? label : `${label}: ${notice}`,
      ...(notice === undefined ? {} : { notice }),
    })
  }
  return [
    { id: "fav", label: "Favoritos", disabled: false, dimmed: false, tooltip: "Favoritos" },
    ...open,
  ]
}

function defaultModel(provider: ProviderStatus): ProviderModel | undefined {
  const marked = provider.models.find(
    (model) => model.isDefault === true && model.isLegacy !== true,
  )
  const anyMarked = provider.models.find((model) => model.isDefault === true)
  const preferred = DEFAULT_MODELS[provider.id]
  const fallback = provider.models.find((model) => model.slug === preferred)
  return (
    marked ??
    fallback ??
    anyMarked ??
    provider.models.find((model) => model.isLegacy !== true) ??
    provider.models[0]
  )
}

export function pickerModelLabels(
  model: Pick<ProviderModel, "badge" | "isDefault" | "isCustom">,
): readonly string[] {
  const labels: string[] = []
  if (model.badge === "new") labels.push("Nuevo")
  if (model.isDefault === true) labels.push("Predeterminado")
  if (model.isCustom === true) labels.push("Personalizado")
  return labels
}

export function modelShortName(model: Pick<ProviderModel, "name" | "shortName">): string {
  return model.shortName ?? shortModelName(model.name)
}

function requiresFor(provider: ProviderStatus, slug: string): string | undefined {
  const update = provider.modelsUpdateRequired?.find((entryFor) => entryFor.slug === slug)
  return update === undefined
    ? undefined
    : `Requiere ${provider.displayName} ≥ ${update.minVersion}`
}

function entry(
  provider: ProviderStatus,
  model: ProviderModel,
  badge: InstanceBadge | undefined,
): PickerModel {
  const requiresLabel = requiresFor(provider, model.slug)
  const color = validAccentColor(provider.accentColor)
  return {
    provider: provider.id,
    instanceId: provider.instanceId,
    instanceName: provider.displayName,
    ...(color === undefined ? {} : { accentColor: color }),
    ...(badge === undefined
      ? {}
      : {
          badgeLabel: badge.label,
          ...(badge.color === undefined
            ? {}
            : { badgeColor: badge.color, badgeTextColor: badge.textColor }),
        }),
    slug: model.slug,
    name: model.name,
    ...(model.shortName === undefined ? {} : { shortName: model.shortName }),
    ...(model.aliases === undefined ? {} : { aliases: model.aliases }),
    ...(model.badge === undefined ? {} : { badge: model.badge }),
    ...(model.isDefault === true ? { isDefault: true } : {}),
    ...(model.isCustom === true ? { isCustom: true } : {}),
    ...(model.isLegacy === true ? { isLegacy: true } : {}),
    ...(requiresLabel === undefined ? {} : { disabled: true, requiresLabel }),
    labels: pickerModelLabels(model),
  }
}

function updateRequiredEntry(
  provider: ProviderStatus,
  update: NonNullable<ProviderStatus["modelsUpdateRequired"]>[number],
  badge: InstanceBadge | undefined,
): PickerModel {
  const color = validAccentColor(provider.accentColor)
  return {
    provider: provider.id,
    instanceId: provider.instanceId,
    instanceName: provider.displayName,
    ...(color === undefined ? {} : { accentColor: color }),
    ...(badge === undefined
      ? {}
      : {
          badgeLabel: badge.label,
          ...(badge.color === undefined
            ? {}
            : { badgeColor: badge.color, badgeTextColor: badge.textColor }),
        }),
    slug: update.slug,
    name: update.name,
    disabled: true,
    requiresLabel: `Requiere ${provider.displayName} ≥ ${update.minVersion}`,
    labels: [],
  }
}

function isCurrent(
  current: CurrentModel | undefined,
  provider: ProviderStatus,
  slug: string,
): boolean {
  if (current === undefined) return false
  const instanceId = current.instanceId ?? current.providerId
  return (
    current.providerId === provider.id &&
    instanceId === provider.instanceId &&
    current.model === slug
  )
}

function listable(
  provider: ProviderStatus,
  model: ProviderModel,
  current: CurrentModel | undefined,
): boolean {
  return model.isLegacy !== true || isCurrent(current, provider, model.slug)
}

function providerEntries(
  provider: ProviderStatus,
  current: CurrentModel | undefined,
  badge: InstanceBadge | undefined,
): readonly PickerModel[] {
  const models = provider.models
    .filter((model) => listable(provider, model, current))
    .map((model) => entry(provider, model, badge))
  const listed = new Set(provider.models.map((model) => model.slug))
  const updates = (provider.modelsUpdateRequired ?? [])
    .filter((update) => !listed.has(update.slug))
    .map((update) => updateRequiredEntry(provider, update, badge))
  return [...models, ...updates]
}

export function favoriteKey(provider: ProviderId, slug: string): string {
  return `${provider}:${slug}`
}

export function favoriteKeyFor(instanceId: string, slug: string): string {
  return `${instanceId}:${slug}`
}

function isFavorite(favorites: ReadonlySet<string>, model: PickerModel): boolean {
  return favorites.has(favoriteKeyFor(model.instanceId, model.slug))
}

const WORD_SPLIT = /[^a-z0-9]+/

function subsequence(token: string, text: string): boolean {
  let at = 0
  for (const char of text) {
    if (char === token[at]) at += 1
    if (at === token.length) return true
  }
  return false
}

function fieldScore(token: string, field: string): number {
  if (field === token) return 100
  if (field.startsWith(token)) return 80
  if (field.split(WORD_SPLIT).some((word) => word.startsWith(token))) return 60
  if (field.includes(token)) return 40
  if (token.length >= 3 && subsequence(token, field)) return 15
  return 0
}

const FAVORITE_BONUS = 25
const EXACT_NAME_BONUS = 1000

export function searchModels(
  providers: readonly ProviderStatus[],
  query: string,
  favorites: ReadonlySet<string>,
  current?: CurrentModel,
): readonly PickerModel[] {
  const normalized = query.trim().toLowerCase()
  const tokens = normalized.split(/\s+/).filter((token) => token !== "")
  if (tokens.length === 0) return []
  const ranked: { readonly model: PickerModel; readonly score: number; readonly order: number }[] =
    []
  for (const provider of providers) {
    const badge = instanceBadge(provider, providers)
    for (const entryModel of providerEntries(provider, current, badge)) {
      const names = [
        entryModel.name,
        modelShortName({ name: entryModel.name, shortName: entryModel.shortName }),
      ].map((name) => name.toLowerCase())
      const others = [
        provider.id,
        provider.instanceId,
        provider.displayName,
        entryModel.slug,
        ...(entryModel.aliases ?? []),
      ].map((field) => field.toLowerCase())
      let score = 0
      for (const token of tokens) {
        const best = Math.max(
          ...names.map((field) => fieldScore(token, field)),
          ...others.map((field) => fieldScore(token, field) * 0.75),
        )
        if (best === 0) {
          score = 0
          break
        }
        score += best
      }
      if (score === 0) continue
      if (names.includes(normalized)) score += EXACT_NAME_BONUS
      if (isFavorite(favorites, entryModel)) score += FAVORITE_BONUS
      ranked.push({ model: entryModel, score, order: ranked.length })
    }
  }
  return ranked
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .map((item) => item.model)
}

export interface PickerSection {
  readonly instanceId: string
  readonly driverId: ProviderId
  readonly displayName: string
  readonly accentColor?: string
  readonly deleted: boolean
  readonly locked: boolean
  readonly notice?: string
}

function deletedEntry(current: CurrentModel): PickerModel {
  const instanceId = current.instanceId ?? current.providerId
  return {
    provider: current.providerId,
    instanceId,
    instanceName: `${instanceId} (eliminada)`,
    slug: current.model,
    name: current.model,
    disabled: true,
    deleted: true,
    labels: [],
  }
}

export function deletedCurrent(
  providers: readonly ProviderStatus[],
  current: CurrentModel | undefined,
): PickerModel | undefined {
  if (current === undefined || current.instanceId === undefined) return undefined
  if (current.instanceId === current.providerId) return undefined
  return providers.some((provider) => provider.instanceId === current.instanceId)
    ? undefined
    : deletedEntry(current)
}

export function pickerSections(
  providers: readonly ProviderStatus[],
  tab: ModelTabId,
  lock: ThreadLock | null,
  current?: CurrentModel,
): readonly PickerSection[] {
  if (tab === "fav") return []
  const sections: PickerSection[] = []
  for (const provider of instancesOf(providers, tab)) {
    const locked = instanceLocked(lock, provider)
    const color = validAccentColor(provider.accentColor)
    const notice = locked ? PROVIDER_SWITCH_LOCKED_REASON : providerNotice(provider)
    sections.push({
      instanceId: provider.instanceId,
      driverId: tab,
      displayName: provider.displayName,
      ...(color === undefined ? {} : { accentColor: color }),
      deleted: false,
      locked,
      ...(notice === undefined ? {} : { notice }),
    })
  }
  const gone = deletedCurrent(providers, current)
  if (gone !== undefined && gone.provider === tab) {
    sections.push({
      instanceId: gone.instanceId,
      driverId: tab,
      displayName: gone.instanceName,
      deleted: true,
      locked: false,
    })
  }
  return sections
}

export function visibleModels(
  providers: readonly ProviderStatus[],
  tab: ModelTabId,
  query: string,
  lock: ThreadLock | null,
  favorites: ReadonlySet<string>,
  current?: CurrentModel,
): readonly PickerModel[] {
  const open = selectable(providers, lock)
  if (query.trim() !== "") return searchModels(open, query, favorites, current)
  if (tab === "fav") {
    return open
      .flatMap((provider) => providerEntries(provider, current, instanceBadge(provider, providers)))
      .filter((model) => isFavorite(favorites, model))
  }
  const own = instancesOf(providers, tab)
  const gone = deletedCurrent(providers, current)
  const usableHere = own.some((provider) => providerAvailability(provider).usable)
  if (!usableHere && gone === undefined) return []
  const models: PickerModel[] = []
  for (const provider of own) {
    const locked = instanceLocked(lock, provider)
    const usable = providerAvailability(provider).usable
    const entries = providerEntries(provider, current, instanceBadge(provider, providers)).map(
      (model) =>
        locked || !usable
          ? {
              ...model,
              disabled: true,
              ...(locked ? { locked: true, lockedReason: PROVIDER_SWITCH_LOCKED_REASON } : {}),
            }
          : model,
    )
    models.push(
      ...entries.filter((model) => isFavorite(favorites, model)),
      ...entries.filter((model) => !isFavorite(favorites, model)),
    )
  }
  if (gone !== undefined && gone.provider === tab) models.push(gone)
  return models
}

export function initialTab(
  providers: readonly ProviderStatus[],
  selected: ProviderId,
  lock: ThreadLock | null,
  favorites: ReadonlySet<string>,
  current?: CurrentModel,
): ModelTabId {
  return visibleModels(providers, "fav", "", lock, favorites, current).length > 0 ? "fav" : selected
}

export function findProviderModel(
  providers: readonly ProviderStatus[],
  selection: Pick<ChatSelection, "providerId" | "model" | "instanceId">,
): { readonly provider: ProviderStatus; readonly model: ProviderModel } | undefined {
  const wanted = selection.instanceId ?? selection.providerId
  const provider = providers.find((candidate) => candidate.instanceId === wanted)
  const model = provider?.models.find((candidate) => candidate.slug === selection.model)
  return provider === undefined || model === undefined ? undefined : { provider, model }
}

function instanceFields(provider: ProviderStatus): Partial<ChatSelection> {
  return {
    ...(provider.instanceId === provider.id ? {} : { instanceId: provider.instanceId }),
    continuationKey: provider.continuationKey,
  }
}

export function resolveSelection(
  saved: ChatSelection | undefined,
  providers: readonly ProviderStatus[],
  ownsSaved = false,
): ChatSelection | null {
  const wantedId = saved?.instanceId ?? saved?.providerId
  const savedProvider =
    wantedId === undefined
      ? undefined
      : providers.find((provider) => provider.instanceId === wantedId)
  if (
    saved !== undefined &&
    savedProvider === undefined &&
    saved.instanceId !== undefined &&
    saved.instanceId !== saved.providerId
  ) {
    return {
      providerId: saved.providerId,
      instanceId: saved.instanceId,
      ...(saved.continuationKey === undefined ? {} : { continuationKey: saved.continuationKey }),
      model: saved.model,
      options: saved.options ?? [],
      runtimeMode: saved.runtimeMode ?? DEFAULT_RUNTIME_MODE,
      interactionMode: "default",
    }
  }
  const kept =
    savedProvider !== undefined && providerAvailability(savedProvider).usable
      ? savedProvider
      : undefined
  const provider =
    kept ??
    providers.find(
      (candidate) => candidate.status === "ready" && providerAvailability(candidate).usable,
    ) ??
    providers.find((candidate) => providerAvailability(candidate).usable)
  if (provider === undefined) return null
  const keepsInstance = kept !== undefined && saved !== undefined
  const savedModel = keepsInstance
    ? provider.models.find((model) => model.slug === saved.model)
    : undefined
  const model = savedModel ?? defaultModel(provider)
  if (model === undefined) return null
  const keepsModel =
    savedModel !== undefined || (keepsInstance && (ownsSaved || saved.chosen === true))
  return {
    providerId: provider.id,
    ...instanceFields(provider),
    model: keepsModel && saved !== undefined ? saved.model : model.slug,
    options: keepsModel ? (saved?.options ?? []) : [],
    runtimeMode: resolveRuntimeMode(
      saved?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
      provider.supportedRuntimeModes,
    ),
    interactionMode: "default",
    ...(keepsModel && saved?.chosen === true ? { chosen: true } : {}),
  }
}

export function alternativeModel(
  selection: ChatSelection,
  providers: readonly ProviderStatus[],
): ProviderModel | undefined {
  const wanted = selection.instanceId ?? selection.providerId
  const provider = providers.find((candidate) => candidate.instanceId === wanted)
  if (provider === undefined) return undefined
  const preferred = defaultModel(provider)
  return preferred?.slug !== selection.model
    ? preferred
    : provider.models.find((model) => model.slug !== selection.model && model.isLegacy !== true)
}

export function unavailableModelText(
  selection: ChatSelection,
  providers: readonly ProviderStatus[],
): string | undefined {
  const wanted = selection.instanceId ?? selection.providerId
  const provider = providers.find((candidate) => candidate.instanceId === wanted)
  if (provider === undefined || findProviderModel(providers, selection) !== undefined) {
    return undefined
  }
  return `El modelo «${selection.model}» no está entre los disponibles en ${provider.displayName}.`
}

export function selectModel(
  selection: ChatSelection,
  providers: readonly ProviderStatus[],
  providerId: ProviderId,
  slug: string,
  instanceId?: string,
): ChatSelection {
  const found = findProviderModel(providers, { providerId, model: slug, instanceId })
  if (found === undefined) return selection
  if (requiresFor(found.provider, slug) !== undefined) return selection
  return {
    providerId,
    ...instanceFields(found.provider),
    model: slug,
    options: keptOptions(found.model, selection.options),
    runtimeMode: resolveRuntimeMode(selection.runtimeMode, found.provider.supportedRuntimeModes),
    interactionMode: selection.interactionMode,
    chosen: true,
  }
}

export function setOption(
  selection: ChatSelection,
  id: string,
  value: ModelOptionValue["value"],
): ChatSelection {
  return {
    ...selection,
    options: [...selection.options.filter((option) => option.id !== id), { id, value }],
  }
}

const STORAGE_KEY = "aivora.model-selection"

interface StoredSelections {
  readonly threads: Readonly<Record<string, ChatSelection>>
  readonly last: ChatSelection | undefined
}

const EMPTY: StoredSelections = { threads: {}, last: undefined }

export interface ModelSelectionStore {
  readonly getSnapshot: () => StoredSelections
  readonly subscribe: (listener: () => void) => () => void
  readonly forThread: (threadKey: string) => ChatSelection | undefined
  readonly owns: (threadKey: string) => boolean
  readonly save: (threadKey: string, selection: ChatSelection) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readStored(storage: Storage | undefined): StoredSelections {
  try {
    const raw = storage?.getItem(STORAGE_KEY)
    if (raw === null || raw === undefined) return EMPTY
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.threads)) return EMPTY
    return {
      threads: parsed.threads as Record<string, ChatSelection>,
      last: isRecord(parsed.last) ? (parsed.last as unknown as ChatSelection) : undefined,
    }
  } catch {
    return EMPTY
  }
}

export function createModelSelectionStore(storage?: Storage): ModelSelectionStore {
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
    forThread: (threadKey) => state.threads[threadKey] ?? state.last,
    owns: (threadKey) => state.threads[threadKey] !== undefined,
    save: (threadKey, selection) => {
      state = { threads: { ...state.threads, [threadKey]: selection }, last: selection }
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {}
      for (const listener of listeners) listener()
    },
  }
}

export function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

export const modelSelectionStore: ModelSelectionStore = createModelSelectionStore(browserStorage())
