import { isProviderInstanceId, type ProviderStatus } from "@aivora/contracts"

export const PROVIDERS_PATH = "/providers"
export const PROVIDERS_REFRESH_PATH = "/providers/refresh"
export const PROVIDERS_TIMEOUT_MS = 60_000

export type RefreshableProviderId = string

export type ProvidersRefusalCode =
  | "malformed_request"
  | "backend_unreachable"
  | "providers_failed"
  | "no_backend"

export type ProvidersOutcome =
  | { readonly ok: true; readonly providers: readonly ProviderStatus[] }
  | {
      readonly ok: false
      readonly refusal: { readonly code: ProvidersRefusalCode; readonly message: string }
    }

export interface ProvidersBridge {
  listProviders(): Promise<ProvidersOutcome>
  refreshProviders(
    instanceId?: RefreshableProviderId,
    refreshModels?: boolean,
  ): Promise<ProvidersOutcome>
}

export interface ProvidersClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface ProvidersClient {
  list(): Promise<ProvidersOutcome>
  refresh(providerId?: unknown, refreshModels?: unknown): Promise<ProvidersOutcome>
}

function refuse(code: ProvidersRefusalCode, message: string): ProvidersOutcome {
  return { ok: false, refusal: { code, message } }
}

export function createProvidersClient(options: ProvidersClientOptions): ProvidersClient {
  const doFetch = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? PROVIDERS_TIMEOUT_MS

  async function call(path: string, body?: string): Promise<ProvidersOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("no_backend", "the backend has not started")
    let response: Response
    try {
      response = await doFetch(new URL(path, baseUrl), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      return refuse(
        "backend_unreachable",
        `the providers request failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      parsed = undefined
    }
    const providers = (parsed as { providers?: unknown } | undefined)?.providers
    if (!response.ok || !Array.isArray(providers)) {
      return refuse(
        "providers_failed",
        `the providers route answered ${String(response.status)} with a body this app cannot read`,
      )
    }
    return { ok: true, providers: providers as ProviderStatus[] }
  }

  return {
    list: () => call(PROVIDERS_PATH),
    refresh(instanceId?: unknown, refreshModels?: unknown) {
      if (instanceId !== undefined && !isProviderInstanceId(instanceId)) {
        return Promise.resolve(
          refuse("malformed_request", "instanceId must be a valid provider instance id"),
        )
      }
      if (refreshModels !== undefined && typeof refreshModels !== "boolean") {
        return Promise.resolve(refuse("malformed_request", "refreshModels must be a boolean"))
      }
      return call(
        PROVIDERS_REFRESH_PATH,
        JSON.stringify({
          ...(instanceId === undefined ? {} : { instanceId }),
          ...(refreshModels === undefined ? {} : { refreshModels }),
        }),
      )
    },
  }
}
