import {
  isProviderInstanceId,
  type ProviderInstanceConfig,
  parseProviderInstanceMutation,
  parseProviderSecrets,
  parseProviderSettings,
} from "@aivora/contracts"
import { parseClaudeLaunchArgs } from "./claude/claude-options.ts"
import type { ProviderRegistry, ProviderRegistryOptions } from "./registry.ts"
import { ProviderInstanceMutationError, splitLaunchArgs } from "./settings-store.ts"

export const PROVIDERS_PATH = "/providers"
export const PROVIDERS_REFRESH_PATH = "/providers/refresh"
export const PROVIDERS_SETTINGS_PATH = "/providers/settings"
export const PROVIDERS_SECRETS_PATH = "/providers/secrets"
export const MAX_PROVIDERS_REQUEST_BYTES = 4 * 1024
export const MAX_PROVIDERS_SETTINGS_REQUEST_BYTES = 2 * 1024 * 1024

export interface ProvidersAnswer {
  readonly status: number
  readonly body: string
}

export async function answerProvidersList(registry: ProviderRegistry): Promise<ProvidersAnswer> {
  return { status: 200, body: JSON.stringify({ providers: await registry.list() }) }
}

function refusal(message: string): ProvidersAnswer {
  return { status: 400, body: JSON.stringify({ error: "malformed_request", message }) }
}

export async function answerProvidersRefresh(
  registry: ProviderRegistry,
  rawBody: string,
): Promise<ProvidersAnswer> {
  let parsed: unknown = {}
  if (rawBody.trim().length > 0) {
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      return refusal("the refresh body is not valid JSON")
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return refusal("the refresh body must be a JSON object")
  }
  const { instanceId, providerId, refreshModels } = parsed as Record<string, unknown>
  const target = instanceId ?? providerId
  if (target !== undefined && !isProviderInstanceId(target)) {
    return refusal("instanceId must be a valid provider instance id")
  }
  if (refreshModels !== undefined && typeof refreshModels !== "boolean") {
    return refusal("refreshModels must be a boolean")
  }
  try {
    const providers = await registry.refresh(target as string | undefined, {
      refreshModels: refreshModels === true,
    })
    return { status: 200, body: JSON.stringify({ providers }) }
  } catch {
    return {
      status: 404,
      body: JSON.stringify({
        error: "invalid_argument",
        message: `unknown provider instance: ${String(target)}`,
      }),
    }
  }
}

function parseJsonBody(rawBody: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(rawBody) }
  } catch {
    return undefined
  }
}

async function recheck(registry: ProviderRegistry): Promise<void> {
  await registry.reconcile()
}

function sensitiveValueError(
  instanceId: string,
  instance: ProviderInstanceConfig,
): string | undefined {
  if (
    instance.environment?.some((variable) => variable.sensitive && variable.value !== undefined)
  ) {
    return `settings.instances.${instanceId}: a sensitive variable must not carry a value`
  }
  return undefined
}

function claudeLaunchError(
  instance: ProviderInstanceConfig,
  instanceId: string,
): string | undefined {
  if (instance.driver !== "claude") return undefined
  const error = parseClaudeLaunchArgs(splitLaunchArgs(instance.config?.launchArgs ?? "")).error
  return error === undefined
    ? undefined
    : `settings.instances.${instanceId}.config.launchArgs: ${error}`
}

export function answerProvidersSettingsGet(registry: ProviderRegistry): ProvidersAnswer {
  return { status: 200, body: JSON.stringify(registry.settings.view()) }
}

export async function answerProvidersSettingsPut(
  registry: ProviderRegistry,
  rawBody: string,
): Promise<ProvidersAnswer> {
  const json = parseJsonBody(rawBody)
  if (json === undefined) return refusal("the settings body is not valid JSON")
  const raw = json.value
  const isMutation =
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    "operation" in (raw as Record<string, unknown>)
  try {
    if (isMutation) {
      const parsed = parseProviderInstanceMutation(raw)
      if (!parsed.ok) return refusal(parsed.error)
      if (parsed.value.operation !== "remove") {
        const sensitive = sensitiveValueError(parsed.value.instanceId, parsed.value.instance)
        if (sensitive !== undefined) return refusal(sensitive)
        const launchError = claudeLaunchError(parsed.value.instance, parsed.value.instanceId)
        if (launchError !== undefined) return refusal(launchError)
      }
      registry.settings.applyMutation(parsed.value)
    } else {
      const parsed = parseProviderSettings(raw)
      if (!parsed.ok) return refusal(parsed.error)
      for (const [instanceId, instance] of Object.entries(parsed.value.instances ?? {})) {
        const sensitive = sensitiveValueError(instanceId, instance)
        if (sensitive !== undefined) return refusal(sensitive)
        const launchError = claudeLaunchError(instance, instanceId)
        if (launchError !== undefined) return refusal(launchError)
      }
      registry.settings.save(parsed.value)
    }
  } catch (error) {
    if (error instanceof ProviderInstanceMutationError) {
      return {
        status: error.code === "conflict" ? 409 : 400,
        body: JSON.stringify({ error: error.code, message: error.message }),
      }
    }
    return {
      status: 500,
      body: JSON.stringify({
        error: "settings_not_saved",
        message: "the provider settings could not be saved",
      }),
    }
  }
  await recheck(registry)
  return { status: 200, body: JSON.stringify(registry.settings.view()) }
}

export async function answerProvidersSecretsPut(
  registry: ProviderRegistry,
  rawBody: string,
): Promise<ProvidersAnswer> {
  const json = parseJsonBody(rawBody)
  if (json === undefined) return refusal("the secrets body is not valid JSON")
  const parsed = parseProviderSecrets(json.value)
  if (!parsed.ok) return refusal(parsed.error)
  registry.settings.setSecrets(parsed.value)
  await recheck(registry)
  return { status: 204, body: "" }
}

export function registryOptionsFromEnv(providers: {
  readonly claudePath?: string
  readonly codexPath?: string
  readonly disabled?: readonly string[]
}): ProviderRegistryOptions {
  return {
    binaries: {
      ...(providers.claudePath === undefined ? {} : { claude: providers.claudePath }),
      ...(providers.codexPath === undefined ? {} : { codex: providers.codexPath }),
    },
    disabled: providers.disabled ?? [],
  }
}
