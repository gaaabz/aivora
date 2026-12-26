import {
  type ProviderEnvironmentVariable,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  type ProviderSettings,
  parseProviderInstanceMutation,
  parseProviderSettings,
} from "@aivora/contracts"
import { ENCRYPTION_UNAVAILABLE_MESSAGE, type SecretsStore } from "./provider-env-store.ts"

export const PROVIDERS_SETTINGS_PATH = "/providers/settings"
export const PROVIDERS_SECRETS_PATH = "/providers/secrets"
export const PROVIDERS_SETTINGS_TIMEOUT_MS = 60_000

export type ProviderSettingsRefusalCode =
  | "malformed_request"
  | "backend_unreachable"
  | "settings_failed"
  | "encryption_unavailable"
  | "conflict"
  | "no_backend"

export type ProviderSettingsOutcome =
  | { readonly ok: true; readonly settings: ProviderSettings }
  | {
      readonly ok: false
      readonly refusal: { readonly code: ProviderSettingsRefusalCode; readonly message: string }
    }

export type ProviderSecretsPushOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly refusal: { readonly code: ProviderSettingsRefusalCode; readonly message: string }
    }

export interface ProviderSettingsBridge {
  getProviderSettings(): Promise<ProviderSettingsOutcome>
  setProviderSettings(
    settings: ProviderSettings | ProviderInstanceMutation,
  ): Promise<ProviderSettingsOutcome>
}

export interface ProviderSettingsClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly store: SecretsStore
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface ProviderSettingsClient {
  get(): Promise<ProviderSettingsOutcome>
  set(settings?: unknown): Promise<ProviderSettingsOutcome>
  pushSecrets(): Promise<ProviderSecretsPushOutcome>
}

type Refusal = { ok: false; refusal: { code: ProviderSettingsRefusalCode; message: string } }

function refuse(code: ProviderSettingsRefusalCode, message: string): Refusal {
  return { ok: false, refusal: { code, message } }
}

function legacyProviders(
  instances: Record<string, ProviderInstanceConfig>,
): ProviderSettings["providers"] {
  const providers: {
    claude?: ProviderSettings["providers"]["claude"]
    codex?: ProviderSettings["providers"]["codex"]
  } = {}
  for (const driver of ["claude", "codex"] as const) {
    const instance = instances[driver]
    if (instance === undefined) continue
    providers[driver] = {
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
  return providers
}

function mapInstances(
  settings: ProviderSettings,
  transform: (
    instanceId: string,
    variable: ProviderEnvironmentVariable,
  ) => ProviderEnvironmentVariable,
): ProviderSettings {
  const instances: Record<string, ProviderInstanceConfig> = {}
  for (const [instanceId, instance] of Object.entries(settings.instances ?? {})) {
    instances[instanceId] =
      instance.environment === undefined
        ? instance
        : {
            ...instance,
            environment: instance.environment.map((variable) => transform(instanceId, variable)),
          }
  }
  return { version: 1, instances, providers: legacyProviders(instances) }
}

function stripValues(settings: ProviderSettings): ProviderSettings {
  return mapInstances(settings, (_id, variable) =>
    variable.sensitive ? { name: variable.name, sensitive: true } : variable,
  )
}

function stripMutation(mutation: ProviderInstanceMutation): ProviderInstanceMutation {
  if (mutation.operation === "remove") return mutation
  return {
    ...mutation,
    instance: {
      ...mutation.instance,
      environment: (mutation.instance.environment ?? []).map((variable) =>
        variable.sensitive ? { name: variable.name, sensitive: true } : variable,
      ),
    },
  }
}

function withConfigured(
  settings: ProviderSettings,
  names: Record<string, readonly string[]>,
): ProviderSettings {
  return mapInstances(settings, (instanceId, variable) =>
    variable.sensitive
      ? {
          name: variable.name,
          sensitive: true,
          value: "",
          valueRedacted: true,
          configured: names[instanceId]?.includes(variable.name) === true,
        }
      : variable,
  )
}

function isMutationInput(input: unknown): boolean {
  return (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    "operation" in (input as Record<string, unknown>)
  )
}

export function createProviderSettingsClient(
  options: ProviderSettingsClientOptions,
): ProviderSettingsClient {
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? PROVIDERS_SETTINGS_TIMEOUT_MS
  let queue: Promise<unknown> = Promise.resolve()

  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task)
    queue = result.catch(() => undefined)
    return result
  }

  async function call(
    method: "GET" | "PUT",
    path: string,
    body?: unknown,
  ): Promise<{ ok: true; response: Response } | Refusal> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("no_backend", "the backend has not started")
    try {
      const response = await doFetch(new URL(path, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      return { ok: true, response }
    } catch {
      return refuse("backend_unreachable", "the providers settings request failed")
    }
  }

  async function readView(response: Response): Promise<ProviderSettingsOutcome> {
    const failed = refuse(
      "settings_failed",
      `the providers settings route answered ${String(response.status)} with a body this app cannot read`,
    )
    if (!response.ok) return failed
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      return failed
    }
    const checked = parseProviderSettings(parsed)
    if (!checked.ok) return failed
    return { ok: true, settings: withConfigured(checked.value, await options.store.names()) }
  }

  async function push(secrets: unknown): Promise<ProviderSecretsPushOutcome> {
    const sent = await call("PUT", PROVIDERS_SECRETS_PATH, secrets)
    if (!sent.ok) return sent
    if (!sent.response.ok) {
      return refuse(
        "settings_failed",
        `the providers secrets route answered ${String(sent.response.status)}`,
      )
    }
    return { ok: true }
  }

  return {
    async get() {
      const sent = await call("GET", PROVIDERS_SETTINGS_PATH)
      if (!sent.ok) return sent
      return readView(sent.response)
    },

    set(input?: unknown) {
      return serialized(() => applySet(input))
    },

    pushSecrets() {
      return serialized(async () => push(await options.store.decrypted()))
    },
  }

  async function applySet(input?: unknown): Promise<ProviderSettingsOutcome> {
    if (options.baseUrl() === undefined) {
      return refuse("no_backend", "the backend has not started")
    }
    if (isMutationInput(input)) {
      const checked = parseProviderInstanceMutation(input)
      if (!checked.ok) return refuse("malformed_request", checked.error)
      const mutation = checked.value
      const prepared =
        mutation.operation === "remove"
          ? await options.store.purgeInstance(mutation.instanceId)
          : await options.store.prepareInstance(
              mutation.instanceId,
              mutation.instance.environment ?? [],
            )
      if (!prepared.ok) {
        return refuse(
          prepared.message === ENCRYPTION_UNAVAILABLE_MESSAGE
            ? "encryption_unavailable"
            : "settings_failed",
          prepared.message,
        )
      }
      const sent = await call("PUT", PROVIDERS_SETTINGS_PATH, stripMutation(mutation))
      if (!sent.ok) return sent
      if (!sent.response.ok) {
        if (sent.response.status === 409) {
          return refuse("conflict", "the provider instance already exists")
        }
        return readView(sent.response)
      }
      try {
        await prepared.commit()
      } catch {
        return refuse("settings_failed", "the sensitive values could not be stored")
      }
      const pushed = await push(prepared.secrets)
      if (!pushed.ok) return pushed
      return readView(sent.response)
    }
    const checked = parseProviderSettings(input)
    if (!checked.ok) return refuse("malformed_request", checked.error)
    const prepared = await options.store.prepare(checked.value)
    if (!prepared.ok) {
      return refuse(
        prepared.message === ENCRYPTION_UNAVAILABLE_MESSAGE
          ? "encryption_unavailable"
          : "settings_failed",
        prepared.message,
      )
    }
    const sent = await call("PUT", PROVIDERS_SETTINGS_PATH, stripValues(checked.value))
    if (!sent.ok) return sent
    if (!sent.response.ok) return readView(sent.response)
    try {
      await prepared.commit()
    } catch {
      return refuse("settings_failed", "the sensitive values could not be stored")
    }
    const pushed = await push(prepared.secrets)
    if (!pushed.ok) return pushed
    return readView(sent.response)
  }
}
