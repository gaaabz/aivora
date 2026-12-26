export type ProviderSettingsProviderId = "claude" | "codex"

export const PROVIDER_SETTINGS_PROVIDER_IDS: readonly ProviderSettingsProviderId[] = [
  "claude",
  "codex",
]

export const PROVIDER_SETTINGS_LIMITS = {
  pathLength: 4096,
  launchArgsLength: 4096,
  customModels: 100,
  modelFieldLength: 256,
  environment: 100,
  envNameLength: 128,
  envValueLength: 8192,
} as const

export type ProviderInstanceId = string

export const PROVIDER_INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/
export const PROVIDER_INSTANCE_ID_MAX_LENGTH = 64
export const DEFAULT_PROVIDER_INSTANCE_IDS: readonly ProviderSettingsProviderId[] = [
  "claude",
  "codex",
]

export function isDefaultProviderInstanceId(
  instanceId: string,
): instanceId is ProviderSettingsProviderId {
  return instanceId === "claude" || instanceId === "codex"
}

export function isProviderInstanceId(value: unknown): value is ProviderInstanceId {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= PROVIDER_INSTANCE_ID_MAX_LENGTH &&
    PROVIDER_INSTANCE_ID_PATTERN.test(value)
  )
}

export function providerInstanceIdError(
  instanceId: unknown,
  taken?: Iterable<string>,
): string | undefined {
  if (typeof instanceId !== "string" || instanceId.length === 0) {
    return "El ID de la instancia es obligatorio."
  }
  if (instanceId.length > PROVIDER_INSTANCE_ID_MAX_LENGTH) {
    return "El ID debe tener 64 caracteres o menos."
  }
  if (!PROVIDER_INSTANCE_ID_PATTERN.test(instanceId)) {
    return "El ID debe empezar con una letra y usar solo letras, números, '-' o '_'."
  }
  if (taken !== undefined && [...taken].includes(instanceId)) {
    return `Ya existe una instancia llamada '${instanceId}'.`
  }
  return undefined
}

export function deriveProviderInstanceId(
  driver: ProviderSettingsProviderId,
  name: string,
  taken: Iterable<string> = [],
): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
  const full = slug === "" ? `${driver}_custom` : `${driver}_${slug}`
  const base = full.slice(0, 48).replace(/_+$/g, "")
  const occupied = new Set<string>([...DEFAULT_PROVIDER_INSTANCE_IDS, ...taken])
  if (!occupied.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const tail = `_${suffix}`
    const candidate = `${base.slice(0, PROVIDER_INSTANCE_ID_MAX_LENGTH - tail.length)}${tail}`
    if (!occupied.has(candidate)) return candidate
  }
}

export interface ProviderEnvironmentVariable {
  readonly name: string
  readonly sensitive: boolean
  readonly value?: string
  readonly configured?: boolean
  readonly valueRedacted?: boolean
}

export interface ProviderCustomModel {
  readonly slug: string
  readonly name: string
}

export interface ProviderInstanceDriverConfig {
  readonly binaryPath?: string
  readonly homePath?: string
  readonly launchArgs?: string
  readonly customModels?: readonly ProviderCustomModel[]
}

export interface ProviderInstanceConfig {
  readonly driver: ProviderSettingsProviderId
  readonly displayName?: string
  readonly accentColor?: string
  readonly enabled?: boolean
  readonly environment?: readonly ProviderEnvironmentVariable[]
  readonly config?: ProviderInstanceDriverConfig
}

export type ProviderInstanceMutation =
  | {
      readonly operation: "create" | "upsert"
      readonly instanceId: ProviderInstanceId
      readonly instance: ProviderInstanceConfig
    }
  | { readonly operation: "remove"; readonly instanceId: ProviderInstanceId }

export interface ProviderSettingsEntry {
  readonly enabled?: boolean
  readonly binaryPath?: string
  readonly homePath?: string
  readonly launchArgs?: string
  readonly customModels?: readonly ProviderCustomModel[]
  readonly environment?: readonly ProviderEnvironmentVariable[]
}

export interface ProviderSettings {
  readonly version: 1
  readonly instances?: Readonly<Record<ProviderInstanceId, ProviderInstanceConfig>>
  readonly providers: { readonly [P in ProviderSettingsProviderId]?: ProviderSettingsEntry }
}

export interface ProviderSecrets {
  readonly instances?: Readonly<Record<ProviderInstanceId, Readonly<Record<string, string>>>>
  readonly providers: {
    readonly [P in ProviderSettingsProviderId]?: Readonly<Record<string, string>>
  }
}

export type ProviderSettingsParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

class Invalid extends Error {}

function fail(message: string): never {
  throw new Invalid(message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${path} must be an object`)
  return value
}

function requireString(value: unknown, path: string, max: number): string {
  if (typeof value !== "string") fail(`${path} must be a string`)
  if (value.length > max) fail(`${path} must be at most ${max} characters`)
  return value
}

function requireBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(`${path} must be a boolean`)
  return value
}

function requireArray(value: unknown, path: string, max: number): readonly unknown[] {
  if (!Array.isArray(value)) fail(`${path} must be an array`)
  if (value.length > max) fail(`${path} must have at most ${max} items`)
  return value
}

function requireEnvName(value: unknown, path: string): string {
  const name = requireString(value, path, PROVIDER_SETTINGS_LIMITS.envNameLength)
  if (!ENV_NAME_PATTERN.test(name)) fail(`${path} must match ${ENV_NAME_PATTERN.source}`)
  return name
}

function requireDriver(value: unknown, path: string): ProviderSettingsProviderId {
  if (value === "claude" || value === "codex") return value
  return fail(`${path} must be one of: claude, codex`)
}

function requireInstanceId(value: unknown, path: string): ProviderInstanceId {
  if (typeof value !== "string") fail(`${path} must be a string`)
  const error = providerInstanceIdError(value)
  if (error !== undefined) fail(`${path}: ${error}`)
  return value
}

function parseEnvironmentVariable(value: unknown, path: string): ProviderEnvironmentVariable {
  const raw = requireRecord(value, path)
  const name = requireEnvName(raw["name"], `${path}.name`)
  const sensitive = requireBoolean(raw["sensitive"], `${path}.sensitive`)
  const result: {
    name: string
    sensitive: boolean
    value?: string
    configured?: boolean
    valueRedacted?: boolean
  } = { name, sensitive }
  if (raw["value"] !== undefined) {
    result.value = requireString(
      raw["value"],
      `${path}.value`,
      PROVIDER_SETTINGS_LIMITS.envValueLength,
    )
  }
  if (raw["configured"] !== undefined) {
    result.configured = requireBoolean(raw["configured"], `${path}.configured`)
  }
  if (raw["valueRedacted"] !== undefined) {
    result.valueRedacted = requireBoolean(raw["valueRedacted"], `${path}.valueRedacted`)
  }
  return result
}

function parseEnvironment(value: unknown, path: string): ProviderEnvironmentVariable[] {
  const items = requireArray(value, path, PROVIDER_SETTINGS_LIMITS.environment)
  const seen = new Set<string>()
  return items.map((item, index) => {
    const variable = parseEnvironmentVariable(item, `${path}[${index}]`)
    if (seen.has(variable.name)) fail(`${path}[${index}].name is a duplicate of an earlier entry`)
    seen.add(variable.name)
    return variable
  })
}

function parseCustomModels(value: unknown, path: string): ProviderCustomModel[] {
  const items = requireArray(value, path, PROVIDER_SETTINGS_LIMITS.customModels)
  return items.map((item, index) => {
    const itemPath = `${path}[${index}]`
    const raw = requireRecord(item, itemPath)
    const slug = requireString(
      raw["slug"],
      `${itemPath}.slug`,
      PROVIDER_SETTINGS_LIMITS.modelFieldLength,
    )
    const name = requireString(
      raw["name"],
      `${itemPath}.name`,
      PROVIDER_SETTINGS_LIMITS.modelFieldLength,
    )
    if (slug.length === 0) fail(`${itemPath}.slug must not be empty`)
    return { slug, name }
  })
}

function parseDriverConfig(value: unknown, path: string): ProviderInstanceDriverConfig {
  const raw = requireRecord(value, path)
  const config: {
    binaryPath?: string
    homePath?: string
    launchArgs?: string
    customModels?: ProviderCustomModel[]
  } = {}
  if (raw["binaryPath"] !== undefined) {
    config.binaryPath = requireString(
      raw["binaryPath"],
      `${path}.binaryPath`,
      PROVIDER_SETTINGS_LIMITS.pathLength,
    )
  }
  if (raw["homePath"] !== undefined) {
    config.homePath = requireString(
      raw["homePath"],
      `${path}.homePath`,
      PROVIDER_SETTINGS_LIMITS.pathLength,
    )
  }
  if (raw["launchArgs"] !== undefined) {
    config.launchArgs = requireString(
      raw["launchArgs"],
      `${path}.launchArgs`,
      PROVIDER_SETTINGS_LIMITS.launchArgsLength,
    )
  }
  if (raw["customModels"] !== undefined) {
    config.customModels = parseCustomModels(raw["customModels"], `${path}.customModels`)
  }
  return config
}

function parseInstanceConfig(value: unknown, path: string): ProviderInstanceConfig {
  const raw = requireRecord(value, path)
  const instance: {
    driver: ProviderSettingsProviderId
    displayName?: string
    accentColor?: string
    enabled?: boolean
    environment?: ProviderEnvironmentVariable[]
    config?: ProviderInstanceDriverConfig
  } = { driver: requireDriver(raw["driver"], `${path}.driver`) }
  if (raw["displayName"] !== undefined) {
    instance.displayName = requireString(
      raw["displayName"],
      `${path}.displayName`,
      PROVIDER_SETTINGS_LIMITS.modelFieldLength,
    )
  }
  if (raw["accentColor"] !== undefined) {
    instance.accentColor = requireString(raw["accentColor"], `${path}.accentColor`, 16)
  }
  if (raw["enabled"] !== undefined) {
    instance.enabled = requireBoolean(raw["enabled"], `${path}.enabled`)
  }
  if (raw["environment"] !== undefined) {
    instance.environment = parseEnvironment(raw["environment"], `${path}.environment`)
  }
  if (raw["config"] !== undefined) {
    instance.config = parseDriverConfig(raw["config"], `${path}.config`)
  }
  return instance
}

function legacyEntryToInstance(
  driver: ProviderSettingsProviderId,
  raw: Record<string, unknown>,
  path: string,
): ProviderInstanceConfig {
  const entry = parseEntry(raw, path)
  const config: {
    binaryPath?: string
    homePath?: string
    launchArgs?: string
    customModels?: ProviderCustomModel[]
  } = {}
  if (entry.binaryPath !== undefined) config.binaryPath = entry.binaryPath
  if (entry.homePath !== undefined) config.homePath = entry.homePath
  if (entry.launchArgs !== undefined) config.launchArgs = entry.launchArgs
  if (entry.customModels !== undefined) config.customModels = [...entry.customModels]
  const instance: {
    driver: ProviderSettingsProviderId
    enabled?: boolean
    environment?: ProviderEnvironmentVariable[]
    config?: typeof config
  } = { driver }
  if (entry.enabled !== undefined) instance.enabled = entry.enabled
  if (entry.environment !== undefined) instance.environment = [...entry.environment]
  if (Object.keys(config).length > 0) instance.config = config
  return instance
}

function instanceToLegacyEntry(instance: ProviderInstanceConfig): ProviderSettingsEntry {
  return {
    ...(instance.enabled === undefined ? {} : { enabled: instance.enabled }),
    ...(instance.config?.binaryPath === undefined
      ? {}
      : { binaryPath: instance.config.binaryPath }),
    ...(instance.config?.homePath === undefined ? {} : { homePath: instance.config.homePath }),
    ...(instance.config?.launchArgs === undefined
      ? {}
      : { launchArgs: instance.config.launchArgs }),
    ...(instance.config?.customModels === undefined
      ? {}
      : { customModels: instance.config.customModels }),
    ...(instance.environment === undefined ? {} : { environment: instance.environment }),
  }
}

function parseEntry(value: unknown, path: string): ProviderSettingsEntry {
  const raw = requireRecord(value, path)
  const entry: {
    enabled?: boolean
    binaryPath?: string
    homePath?: string
    launchArgs?: string
    customModels?: ProviderCustomModel[]
    environment?: ProviderEnvironmentVariable[]
  } = {}
  if (raw["enabled"] !== undefined)
    entry.enabled = requireBoolean(raw["enabled"], `${path}.enabled`)
  if (raw["binaryPath"] !== undefined) {
    entry.binaryPath = requireString(
      raw["binaryPath"],
      `${path}.binaryPath`,
      PROVIDER_SETTINGS_LIMITS.pathLength,
    )
  }
  if (raw["homePath"] !== undefined) {
    entry.homePath = requireString(
      raw["homePath"],
      `${path}.homePath`,
      PROVIDER_SETTINGS_LIMITS.pathLength,
    )
  }
  if (raw["launchArgs"] !== undefined) {
    entry.launchArgs = requireString(
      raw["launchArgs"],
      `${path}.launchArgs`,
      PROVIDER_SETTINGS_LIMITS.launchArgsLength,
    )
  }
  if (raw["customModels"] !== undefined) {
    entry.customModels = parseCustomModels(raw["customModels"], `${path}.customModels`)
  }
  if (raw["environment"] !== undefined) {
    entry.environment = parseEnvironment(raw["environment"], `${path}.environment`)
  }
  return entry
}

function guard<T>(parse: () => T): ProviderSettingsParseResult<T> {
  try {
    return { ok: true, value: parse() }
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: error.message }
    throw error
  }
}

function withProviders(
  instances: Record<string, ProviderInstanceConfig>,
): ProviderSettings["providers"] {
  const providers: { [P in ProviderSettingsProviderId]?: ProviderSettingsEntry } = {}
  for (const id of PROVIDER_SETTINGS_PROVIDER_IDS) {
    const instance = instances[id]
    if (instance !== undefined) providers[id] = instanceToLegacyEntry(instance)
  }
  return providers
}

export function parseProviderSettings(
  input: unknown,
): ProviderSettingsParseResult<ProviderSettings> {
  return guard(() => {
    const raw = requireRecord(input, "settings")
    if (raw["version"] !== 1) fail("settings.version must be 1")
    const instances: Record<string, ProviderInstanceConfig> = {}
    if (raw["instances"] !== undefined) {
      const instancesRaw = requireRecord(raw["instances"], "settings.instances")
      for (const [key, entry] of Object.entries(instancesRaw)) {
        requireInstanceId(key, `settings.instances.${key}`)
        const instance = parseInstanceConfig(entry, `settings.instances.${key}`)
        if (isDefaultProviderInstanceId(key) && instance.driver !== key) {
          fail(`settings.instances.${key}.driver must match the reserved instance id '${key}'`)
        }
        instances[key] = instance
      }
    }
    if (raw["providers"] !== undefined) {
      const providersRaw = requireRecord(raw["providers"], "settings.providers")
      for (const [key, entry] of Object.entries(providersRaw)) {
        const driver = requireDriver(key, `settings.providers.${key}`)
        if (instances[driver] === undefined) {
          instances[driver] = legacyEntryToInstance(
            driver,
            requireRecord(entry, `settings.providers.${driver}`),
            `settings.providers.${driver}`,
          )
        }
      }
    }
    if (raw["instances"] === undefined && raw["providers"] === undefined) {
      fail("settings.instances must be an object")
    }
    return { version: 1, instances, providers: withProviders(instances) }
  })
}

export function parseProviderInstanceMutation(
  input: unknown,
): ProviderSettingsParseResult<ProviderInstanceMutation> {
  return guard(() => {
    const raw = requireRecord(input, "mutation")
    const operation = raw["operation"]
    if (operation !== "create" && operation !== "upsert" && operation !== "remove") {
      fail("mutation.operation must be one of: create, upsert, remove")
    }
    const instanceId = requireInstanceId(raw["instanceId"], "mutation.instanceId")
    if (operation === "remove") return { operation, instanceId }
    const instance = parseInstanceConfig(raw["instance"], "mutation.instance")
    if (isDefaultProviderInstanceId(instanceId) && instance.driver !== instanceId) {
      fail(`mutation.instance.driver must match the reserved instance id '${instanceId}'`)
    }
    return { operation, instanceId, instance }
  })
}

export function parseProviderSecrets(input: unknown): ProviderSettingsParseResult<ProviderSecrets> {
  return guard(() => {
    const raw = requireRecord(input, "secrets")
    const instances: Record<string, Record<string, string>> = {}
    const parseValues = (entry: unknown, path: string): Record<string, string> => {
      const valuesRaw = requireRecord(entry, path)
      const values: Record<string, string> = {}
      let index = 0
      for (const [name, secret] of Object.entries(valuesRaw)) {
        index += 1
        requireEnvName(name, `${path} name #${index}`)
        const checked = requireString(
          secret,
          `${path} value #${index}`,
          PROVIDER_SETTINGS_LIMITS.envValueLength,
        )
        Object.defineProperty(values, name, {
          value: checked,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      return values
    }
    if (raw["instances"] !== undefined) {
      const instancesRaw = requireRecord(raw["instances"], "secrets.instances")
      for (const [key, entry] of Object.entries(instancesRaw)) {
        requireInstanceId(key, `secrets.instances.${key}`)
        instances[key] = parseValues(entry, `secrets.instances.${key}`)
      }
    }
    if (raw["providers"] !== undefined) {
      const providersRaw = requireRecord(raw["providers"], "secrets.providers")
      for (const [key, entry] of Object.entries(providersRaw)) {
        const driver = requireDriver(key, `secrets.providers.${key}`)
        if (instances[driver] === undefined) {
          instances[driver] = parseValues(entry, `secrets.providers.${driver}`)
        }
      }
    }
    if (raw["instances"] === undefined && raw["providers"] === undefined) {
      fail("secrets.instances must be an object")
    }
    const providers: { [P in ProviderSettingsProviderId]?: Record<string, string> } = {}
    for (const id of PROVIDER_SETTINGS_PROVIDER_IDS) {
      if (instances[id] !== undefined) providers[id] = instances[id]
    }
    return { instances, providers }
  })
}

export const ACCENT_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

export function validAccentColor(value: string | undefined): string | undefined {
  return value !== undefined && ACCENT_COLOR_PATTERN.test(value) ? value : undefined
}

export function humanizeProviderInstanceId(instanceId: string): string {
  return instanceId
    .split(/[_-]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

export function resolveProviderInstanceDisplayName(input: {
  readonly driver?: ProviderSettingsProviderId
  readonly driverDisplayName: string
  readonly instanceId: string
  readonly displayName?: string
}): string {
  const own = input.displayName?.trim()
  if (own !== undefined && own !== "" && own !== input.driverDisplayName) return own
  const driverId = input.driver ?? input.driverDisplayName.toLowerCase()
  if (input.instanceId !== driverId) {
    const humanized = humanizeProviderInstanceId(input.instanceId)
    if (humanized !== "") return humanized
  }
  return input.driverDisplayName
}
