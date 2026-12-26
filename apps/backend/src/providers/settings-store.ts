import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  isDefaultProviderInstanceId,
  isProviderInstanceId,
  type ProviderCustomModel,
  type ProviderEnvironmentVariable,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  type ProviderSecrets,
  type ProviderSettings,
  type ProviderSettingsEntry,
  parseProviderSettings,
  providerInstanceIdError,
  resolveProviderInstanceDisplayName,
  validAccentColor,
} from "@aivora/contracts"
import { DETECTED_PROVIDER_IDS, type DetectedProviderId, PROVIDER_MANIFEST } from "./catalog.ts"
import {
  type EnvMap,
  expandInstanceHome,
  INSTANCE_HOME_VARIABLES,
  instanceContinuationKey,
  mergeInstanceEnvironment,
  resolveInstanceHomeDir,
} from "./instance-environment.ts"

export const PROVIDER_SETTINGS_FILE = "providers-settings.json"
export type { EnvMap }

const ENTRY_FIELDS = ["driver", "displayName", "accentColor", "enabled", "environment", "config"]
const CONFIG_FIELDS = ["binaryPath", "homePath", "launchArgs", "customModels"]

export interface ProviderRuntimeConfig {
  readonly enabled: boolean
  readonly binary: string | undefined
  readonly command: string
  readonly launchArgs: readonly string[]
  readonly env: EnvMap
  readonly driver: DetectedProviderId
  readonly instanceId: ProviderInstanceId
  readonly displayName: string
  readonly accentColor?: string
  readonly homeDir: string
  readonly continuationKey: string
}

export interface ProviderSettingsDefaults {
  readonly binaries?: Partial<Record<DetectedProviderId, string>>
  readonly disabled?: readonly string[]
}

export interface ProviderSettingsStoreOptions {
  readonly dir?: string
  readonly homeDir?: string
  readonly defaults?: ProviderSettingsDefaults
  readonly locate?: LocateProvider
}

export interface LocatedProvider {
  readonly command: string
  readonly env: EnvMap
}

export type LocateProvider = (
  driver: DetectedProviderId,
  env: EnvMap,
) => LocatedProvider | undefined

export interface ProviderInstanceDescriptor {
  readonly instanceId: ProviderInstanceId
  readonly driver: DetectedProviderId
  readonly displayName: string
  readonly accentColor?: string
  readonly enabled: boolean
  readonly isDefault: boolean
  readonly entry?: ProviderInstanceConfig
  readonly continuationKey: string
}

export type ProviderInstanceChangeKind = "created" | "removed" | "presentation" | "execution"

export interface ProviderInstanceChange {
  readonly instanceId: ProviderInstanceId
  readonly driver: DetectedProviderId
  readonly kind: ProviderInstanceChangeKind
}

export type ProviderInstanceChangeListener = (changes: readonly ProviderInstanceChange[]) => void

export interface ProviderSettingsSource {
  runtime(instanceId: string, env?: EnvMap): ProviderRuntimeConfig
  instances?(): ProviderInstanceDescriptor[]
  instance?(instanceId: string): ProviderInstanceDescriptor | undefined
}

export interface ProviderSettingsStore extends ProviderSettingsSource {
  instances(): ProviderInstanceDescriptor[]
  instance(instanceId: string): ProviderInstanceDescriptor | undefined
  view(): ProviderSettings
  save(settings: ProviderSettings): ProviderInstanceId[]
  applyMutation(mutation: ProviderInstanceMutation): ProviderInstanceId[]
  setSecrets(secrets: ProviderSecrets): ProviderInstanceId[]
  subscribe(listener: ProviderInstanceChangeListener): () => void
}

export class ProviderInstanceMutationError extends Error {
  readonly code: "conflict" | "invalid"
  constructor(code: "conflict" | "invalid", message: string) {
    super(message)
    this.code = code
  }
}

type Entries = Map<ProviderInstanceId, ProviderInstanceConfig>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function providerDisabledMessage(nameOrId: string): string {
  const known = PROVIDER_MANIFEST[nameOrId as DetectedProviderId]
  const name = known?.displayName ?? nameOrId
  return `${name} está desactivado en los ajustes de Aivora.`
}

export function splitLaunchArgs(text: string): string[] {
  const args: string[] = []
  let current = ""
  let quote: string | undefined
  let started = false
  for (const char of text) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else current += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) args.push(current)
      current = ""
      started = false
    } else {
      current += char
      started = true
    }
  }
  if (started) args.push(current)
  return args
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === "" ? undefined : trimmed
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && (error as { code?: unknown }).code === "ENOENT"
}

function entriesOf(raw: Record<string, unknown>): {
  readonly entries: Entries
  readonly invalid: ReadonlySet<ProviderInstanceId>
} {
  const entries: Entries = new Map()
  const invalid = new Set<ProviderInstanceId>()
  const instancesRaw = isRecord(raw.instances) ? raw.instances : undefined
  if (instancesRaw !== undefined) {
    for (const [key, value] of Object.entries(instancesRaw)) {
      if (!isProviderInstanceId(key)) {
        invalid.add(key)
        continue
      }
      const parsed = parseProviderSettings({ version: 1, instances: { [key]: value } })
      const entry = parsed.ok ? parsed.value.instances?.[key] : undefined
      if (entry !== undefined) entries.set(key, entry)
      else invalid.add(key)
    }
  }
  const providersRaw = isRecord(raw.providers) ? raw.providers : undefined
  if (providersRaw !== undefined) {
    for (const [key, value] of Object.entries(providersRaw)) {
      if (!isDefaultProviderInstanceId(key)) {
        invalid.add(key)
        continue
      }
      const parsed = parseProviderSettings({ version: 1, providers: { [key]: value } })
      const entry = parsed.ok ? parsed.value.instances?.[key] : undefined
      if (entry !== undefined) {
        if (!entries.has(key)) entries.set(key, entry)
      } else {
        invalid.add(key)
      }
    }
  }
  return { entries, invalid }
}

function normalizeConfig(
  config: ProviderInstanceConfig["config"],
): Record<string, unknown> | undefined {
  if (config === undefined) return undefined
  const normalized: Record<string, unknown> = {}
  const binaryPath = nonEmpty(config.binaryPath)
  if (binaryPath !== undefined) normalized.binaryPath = binaryPath
  const homePath = nonEmpty(config.homePath)
  if (homePath !== undefined) normalized.homePath = homePath
  const launchArgs = nonEmpty(config.launchArgs)
  if (launchArgs !== undefined) normalized.launchArgs = launchArgs
  if (config.customModels !== undefined && config.customModels.length > 0) {
    normalized.customModels = config.customModels.map(
      (model): ProviderCustomModel => ({ slug: model.slug, name: model.name }),
    )
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

function normalizeInstance(instance: ProviderInstanceConfig): Record<string, unknown> {
  const normalized: Record<string, unknown> = { driver: instance.driver }
  const displayName = nonEmpty(instance.displayName)
  if (displayName !== undefined) normalized.displayName = displayName
  const accentColor = validAccentColor(instance.accentColor)
  if (accentColor !== undefined) normalized.accentColor = accentColor
  if (instance.enabled !== undefined) normalized.enabled = instance.enabled
  if (instance.environment !== undefined && instance.environment.length > 0) {
    normalized.environment = instance.environment.map((variable) =>
      variable.sensitive
        ? { name: variable.name, sensitive: true }
        : { name: variable.name, value: variable.value ?? "", sensitive: false },
    )
  }
  const config = normalizeConfig(instance.config)
  if (config !== undefined) normalized.config = config
  return normalized
}

class Store implements ProviderSettingsStore {
  readonly #file: string | undefined
  readonly #home: string
  readonly #defaults: ProviderSettingsDefaults
  readonly #locate: LocateProvider | undefined
  readonly #secrets = new Map<ProviderInstanceId, Map<string, string>>()
  readonly #listeners = new Set<ProviderInstanceChangeListener>()
  #raw: Record<string, unknown> | undefined
  #entries: Entries = new Map()
  #invalid: ReadonlySet<ProviderInstanceId> = new Set()
  #unreadable = false

  constructor(options: ProviderSettingsStoreOptions) {
    this.#file = options.dir === undefined ? undefined : join(options.dir, PROVIDER_SETTINGS_FILE)
    this.#home = options.homeDir ?? homedir()
    this.#defaults = options.defaults ?? {}
    this.#locate = options.locate
  }

  #load(): Record<string, unknown> {
    if (this.#raw !== undefined) return this.#raw
    let raw: Record<string, unknown> = {}
    let unreadable = false
    if (this.#file !== undefined) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.#file, "utf8"))
        if (isRecord(parsed)) raw = parsed
        else unreadable = true
      } catch (error) {
        unreadable = !isMissingFile(error)
      }
    }
    const { entries, invalid } = entriesOf(raw)
    this.#entries = entries
    this.#unreadable = unreadable
    this.#invalid = unreadable ? new Set<string>() : invalid
    if (!unreadable) this.#raw = raw
    return raw
  }

  #enabled(instanceId: ProviderInstanceId, entry: ProviderInstanceConfig | undefined): boolean {
    if (this.#unreadable || this.#invalid.has(instanceId)) return false
    const driver = entry?.driver ?? (instanceId as DetectedProviderId)
    return entry?.enabled ?? !(this.#defaults.disabled ?? []).includes(driver)
  }

  #driverOf(instanceId: ProviderInstanceId): DetectedProviderId | undefined {
    const entry = this.#entries.get(instanceId)
    if (entry !== undefined) return entry.driver
    if (isDefaultProviderInstanceId(instanceId)) return instanceId
    return undefined
  }

  #descriptor(
    instanceId: ProviderInstanceId,
    entry: ProviderInstanceConfig | undefined,
    driver: DetectedProviderId,
  ): ProviderInstanceDescriptor {
    const homeDir = resolveInstanceHomeDir(driver, {
      homePath: entry?.config?.homePath,
      variables: entry?.environment,
      secrets: this.#secrets.get(instanceId),
      baseEnv: process.env,
      homeDir: this.#home,
    })
    return {
      instanceId,
      driver,
      displayName: resolveProviderInstanceDisplayName({
        driver,
        driverDisplayName: PROVIDER_MANIFEST[driver].displayName,
        instanceId,
        displayName: entry?.displayName,
      }),
      ...(validAccentColor(entry?.accentColor) === undefined
        ? {}
        : { accentColor: validAccentColor(entry?.accentColor) }),
      enabled: this.#enabled(instanceId, entry),
      isDefault: isDefaultProviderInstanceId(instanceId),
      ...(entry === undefined ? {} : { entry }),
      continuationKey: instanceContinuationKey(driver, homeDir),
    }
  }

  instances(): ProviderInstanceDescriptor[] {
    this.#load()
    const result: ProviderInstanceDescriptor[] = []
    for (const driver of DETECTED_PROVIDER_IDS) {
      result.push(this.#descriptor(driver, this.#entries.get(driver), driver))
      for (const [instanceId, entry] of this.#entries) {
        if (entry.driver !== driver || instanceId === driver) continue
        result.push(this.#descriptor(instanceId, entry, driver))
      }
    }
    return result
  }

  instance(instanceId: string): ProviderInstanceDescriptor | undefined {
    this.#load()
    const driver = this.#driverOf(instanceId)
    if (driver === undefined) return undefined
    return this.#descriptor(instanceId, this.#entries.get(instanceId), driver)
  }

  #explicitBinary(
    instanceId: ProviderInstanceId,
    entry: ProviderInstanceConfig | undefined,
    env: EnvMap,
  ): string | undefined {
    const fromSettings = nonEmpty(entry?.config?.binaryPath)
    if (fromSettings !== undefined) return expandInstanceHome(fromSettings, this.#home)
    if (!isDefaultProviderInstanceId(instanceId)) return undefined
    const driver = instanceId
    return (
      nonEmpty(this.#defaults.binaries?.[driver]) ??
      nonEmpty(env[`AIVORA_${driver.toUpperCase()}_PATH`])
    )
  }

  runtime(instanceId: string, baseEnv: EnvMap = process.env): ProviderRuntimeConfig {
    this.#load()
    const entry = this.#entries.get(instanceId)
    const driver = this.#driverOf(instanceId) ?? (instanceId as DetectedProviderId)
    const secrets = this.#secrets.get(instanceId)
    const env = mergeInstanceEnvironment(baseEnv, entry?.environment ?? [], secrets)
    const homePath = nonEmpty(entry?.config?.homePath)
    if (homePath !== undefined && PROVIDER_MANIFEST[driver] !== undefined) {
      env[INSTANCE_HOME_VARIABLES[driver]] = expandInstanceHome(homePath, this.#home)
    }
    const homeDir = resolveInstanceHomeDir(driver, {
      homePath: entry?.config?.homePath,
      variables: entry?.environment,
      secrets,
      baseEnv,
      homeDir: this.#home,
    })
    const binary = this.#explicitBinary(instanceId, entry, baseEnv)
    const located = binary === undefined ? this.#locate?.(driver, env) : undefined
    const accentColor = validAccentColor(entry?.accentColor)
    return {
      enabled: this.#enabled(instanceId, entry) && this.#driverOf(instanceId) !== undefined,
      binary,
      command: binary ?? located?.command ?? PROVIDER_MANIFEST[driver]?.binary ?? instanceId,
      launchArgs: splitLaunchArgs(entry?.config?.launchArgs ?? ""),
      env: { ...env, ...located?.env },
      driver,
      instanceId,
      displayName: resolveProviderInstanceDisplayName({
        driver,
        driverDisplayName: PROVIDER_MANIFEST[driver]?.displayName ?? driver,
        instanceId,
        displayName: entry?.displayName,
      }),
      ...(accentColor === undefined ? {} : { accentColor }),
      homeDir,
      continuationKey: instanceContinuationKey(driver, homeDir),
    }
  }

  view(): ProviderSettings {
    this.#load()
    const instances: Record<string, ProviderInstanceConfig> = {}
    for (const [instanceId, entry] of this.#entries) {
      const secrets = this.#secrets.get(instanceId)
      const config = normalizeConfig(entry.config)
      instances[instanceId] = {
        driver: entry.driver,
        ...(nonEmpty(entry.displayName) === undefined
          ? {}
          : { displayName: nonEmpty(entry.displayName) }),
        ...(validAccentColor(entry.accentColor) === undefined
          ? {}
          : { accentColor: validAccentColor(entry.accentColor) }),
        ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
        ...(config === undefined
          ? {}
          : {
              config: config as ProviderInstanceConfig["config"],
            }),
        ...(entry.environment === undefined || entry.environment.length === 0
          ? {}
          : {
              environment: entry.environment.map(
                (variable): ProviderEnvironmentVariable =>
                  variable.sensitive
                    ? {
                        name: variable.name,
                        sensitive: true,
                        value: "",
                        valueRedacted: true,
                        configured: secrets?.has(variable.name) === true,
                      }
                    : { name: variable.name, sensitive: false, value: variable.value ?? "" },
              ),
            }),
      }
    }
    const providers: { claude?: ProviderSettingsEntry; codex?: ProviderSettingsEntry } = {}
    for (const id of DETECTED_PROVIDER_IDS) {
      const entry = this.#entries.get(id)
      const secrets = this.#secrets.get(id)
      providers[id] = {
        enabled: this.#enabled(id, entry),
        binaryPath: entry?.config?.binaryPath ?? "",
        homePath: entry?.config?.homePath ?? "",
        launchArgs: entry?.config?.launchArgs ?? "",
        customModels: entry?.config?.customModels ?? [],
        environment: (entry?.environment ?? []).map(
          (variable): ProviderEnvironmentVariable =>
            variable.sensitive
              ? {
                  name: variable.name,
                  sensitive: true,
                  value: "",
                  valueRedacted: true,
                  configured: secrets?.has(variable.name) === true,
                }
              : { name: variable.name, sensitive: false, value: variable.value ?? "" },
        ),
      }
    }
    return { version: 1, instances, providers }
  }

  #write(content: Record<string, unknown>): void {
    if (this.#file === undefined) return
    const temporary = `${this.#file}.${process.pid}.tmp`
    try {
      mkdirSync(join(this.#file, ".."), { recursive: true })
      writeFileSync(temporary, `${JSON.stringify(content, null, 2)}\n`)
      renameSync(temporary, this.#file)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }

  #persist(instancesRaw: Record<string, unknown>): void {
    const existing = this.#load()
    if (this.#unreadable) {
      throw new Error("the provider settings file is unreadable or corrupt and was not overwritten")
    }
    const next: Record<string, unknown> = { ...existing, version: 1, instances: instancesRaw }
    delete next.providers
    this.#write(next)
    this.#raw = next
    const { entries, invalid } = entriesOf(next)
    this.#entries = entries
    this.#invalid = invalid
  }

  #instancesRaw(): Record<string, unknown> {
    const raw: Record<string, unknown> = {}
    for (const [instanceId, entry] of this.#entries) {
      raw[instanceId] = this.#mergedRaw(instanceId, entry)
    }
    return raw
  }

  #mergedRaw(
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ): Record<string, unknown> {
    const existing = this.#load()
    const instancesRaw = isRecord(existing.instances) ? existing.instances : {}
    const keptRaw = isRecord(instancesRaw[instanceId]) ? { ...instancesRaw[instanceId] } : {}
    const keptConfig = isRecord(keptRaw.config) ? { ...keptRaw.config } : {}
    for (const field of CONFIG_FIELDS) delete keptConfig[field]
    for (const field of ENTRY_FIELDS) delete keptRaw[field]
    const legacyProviders = isRecord(existing.providers) ? existing.providers : {}
    const legacyEntry = isRecord(legacyProviders[instanceId]) ? legacyProviders[instanceId] : {}
    for (const [key, value] of Object.entries(legacyEntry)) {
      if (
        key !== "enabled" &&
        key !== "binaryPath" &&
        key !== "homePath" &&
        key !== "launchArgs" &&
        key !== "customModels" &&
        key !== "environment" &&
        !(key in keptRaw)
      ) {
        keptRaw[key] = value
      }
    }
    const normalized = normalizeInstance(instance)
    if (Object.keys(keptConfig).length > 0) {
      normalized.config = {
        ...(normalized.config as Record<string, unknown> | undefined),
        ...keptConfig,
      }
    }
    return { ...keptRaw, ...normalized }
  }

  #executionFingerprint(instanceId: ProviderInstanceId): string {
    const entry = this.#entries.get(instanceId)
    const secrets = this.#secrets.get(instanceId)
    return JSON.stringify([
      entry?.driver ?? null,
      this.#enabled(instanceId, entry),
      nonEmpty(entry?.config?.binaryPath) ?? null,
      nonEmpty(entry?.config?.homePath) ?? null,
      nonEmpty(entry?.config?.launchArgs) ?? null,
      (entry?.config?.customModels ?? []).map((model) => [model.slug, model.name]),
      (entry?.environment ?? []).map((variable) =>
        variable.sensitive
          ? [variable.name, true, secrets?.get(variable.name) ?? null]
          : [variable.name, false, variable.value ?? ""],
      ),
    ])
  }

  #presentationFingerprint(instanceId: ProviderInstanceId): string {
    const entry = this.#entries.get(instanceId)
    return JSON.stringify([
      nonEmpty(entry?.displayName) ?? null,
      validAccentColor(entry?.accentColor) ?? null,
    ])
  }

  #snapshot(): Map<ProviderInstanceId, { exec: string; pres: string }> {
    this.#load()
    const snapshot = new Map<ProviderInstanceId, { exec: string; pres: string }>()
    for (const descriptor of this.instances()) {
      snapshot.set(descriptor.instanceId, {
        exec: this.#executionFingerprint(descriptor.instanceId),
        pres: this.#presentationFingerprint(descriptor.instanceId),
      })
    }
    return snapshot
  }

  #diff(before: Map<ProviderInstanceId, { exec: string; pres: string }>): ProviderInstanceChange[] {
    const after = this.#snapshot()
    const changes: ProviderInstanceChange[] = []
    const ids = new Set<ProviderInstanceId>([...before.keys(), ...after.keys()])
    for (const instanceId of ids) {
      const prior = before.get(instanceId)
      const current = after.get(instanceId)
      const driver = this.#driverOf(instanceId) ?? (instanceId as DetectedProviderId)
      const wasExplicit = prior !== undefined
      const isExplicit =
        current !== undefined &&
        (this.#entries.has(instanceId) || isDefaultProviderInstanceId(instanceId))
      if (
        prior === undefined &&
        current !== undefined &&
        !isDefaultProviderInstanceId(instanceId)
      ) {
        changes.push({ instanceId, driver, kind: "created" })
        continue
      }
      if (current === undefined) {
        changes.push({ instanceId, driver, kind: "removed" })
        continue
      }
      if (prior !== undefined && prior.exec !== current.exec) {
        changes.push({ instanceId, driver, kind: "execution" })
      } else if (prior !== undefined && prior.pres !== current.pres) {
        changes.push({ instanceId, driver, kind: "presentation" })
      } else if (prior === undefined && isExplicit) {
        changes.push({ instanceId, driver, kind: "execution" })
      }
      void wasExplicit
    }
    return changes
  }

  #notify(changes: readonly ProviderInstanceChange[]): void {
    for (const listener of this.#listeners) {
      try {
        listener(changes)
      } catch {}
    }
  }

  subscribe(listener: ProviderInstanceChangeListener): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  save(settings: ProviderSettings): ProviderInstanceId[] {
    this.#load()
    if (this.#unreadable) {
      throw new Error("the provider settings file is unreadable or corrupt and was not overwritten")
    }
    const before = this.#snapshot()
    const instancesRaw = this.#instancesRaw()
    const incoming: Record<string, ProviderInstanceConfig> = {
      ...(settings.instances ?? {}),
    }
    if (settings.instances === undefined) {
      for (const driver of DETECTED_PROVIDER_IDS) {
        const legacy = settings.providers[driver]
        if (legacy === undefined) continue
        incoming[driver] = {
          driver,
          ...(legacy.enabled === undefined ? {} : { enabled: legacy.enabled }),
          ...(legacy.environment === undefined ? {} : { environment: legacy.environment }),
          config: {
            ...(legacy.binaryPath === undefined ? {} : { binaryPath: legacy.binaryPath }),
            ...(legacy.homePath === undefined ? {} : { homePath: legacy.homePath }),
            ...(legacy.launchArgs === undefined ? {} : { launchArgs: legacy.launchArgs }),
            ...(legacy.customModels === undefined ? {} : { customModels: legacy.customModels }),
          },
        }
      }
    }
    for (const [instanceId, instance] of Object.entries(incoming)) {
      if (isDefaultProviderInstanceId(instanceId) && instance.driver !== instanceId) {
        throw new ProviderInstanceMutationError(
          "invalid",
          `mutation.instance.driver must match the reserved instance id '${instanceId}'`,
        )
      }
      instancesRaw[instanceId] = this.#mergedRaw(instanceId, instance)
    }
    this.#persist(instancesRaw)
    const changes = this.#diff(before)
    this.#notify(changes)
    return changes.map((change) => change.instanceId)
  }

  applyMutation(mutation: ProviderInstanceMutation): ProviderInstanceId[] {
    this.#load()
    if (this.#unreadable) {
      throw new Error("the provider settings file is unreadable or corrupt and was not overwritten")
    }
    const { instanceId, operation } = mutation
    const idError = providerInstanceIdError(instanceId)
    if (idError !== undefined) throw new ProviderInstanceMutationError("invalid", idError)
    if (
      operation !== "remove" &&
      isDefaultProviderInstanceId(instanceId) &&
      mutation.instance.driver !== instanceId
    ) {
      throw new ProviderInstanceMutationError(
        "invalid",
        `mutation.instance.driver must match the reserved instance id '${instanceId}'`,
      )
    }
    if (operation === "create") {
      if (this.#entries.has(instanceId) || isDefaultProviderInstanceId(instanceId)) {
        throw new ProviderInstanceMutationError(
          "conflict",
          providerInstanceIdError(instanceId, [instanceId]) ?? "conflict",
        )
      }
    }
    const before = this.#snapshot()
    const instancesRaw = this.#instancesRaw()
    if (operation === "remove") {
      delete instancesRaw[instanceId]
      this.#secrets.delete(instanceId)
    } else {
      instancesRaw[instanceId] = this.#mergedRaw(instanceId, mutation.instance)
    }
    this.#persist(instancesRaw)
    const changes = this.#diff(before)
    this.#notify(changes)
    return changes.map((change) => change.instanceId)
  }

  setSecrets(secrets: ProviderSecrets): ProviderInstanceId[] {
    this.#load()
    const before = this.#snapshot()
    this.#secrets.clear()
    const incoming = secrets.instances ?? secrets.providers
    for (const [instanceId, values] of Object.entries(incoming)) {
      this.#secrets.set(instanceId, new Map(Object.entries(values)))
    }
    const changes = this.#diff(before)
    this.#notify(changes)
    return changes
      .filter((change) => change.kind === "execution")
      .map((change) => change.instanceId)
  }
}

export function createProviderSettingsStore(
  options: ProviderSettingsStoreOptions = {},
): ProviderSettingsStore {
  return new Store(options)
}
