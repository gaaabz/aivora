import {
  type ProviderSetup,
  type ProviderSetupOutcome,
  parseProviderSetupCommand,
} from "@aivora/contracts"

export const PROVIDER_SETUP_PATH = "/providers/setup"
export const PROVIDER_SETUP_TIMEOUT_MS = 30_000

export interface ProviderSetupClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface ProviderSetupClient {
  status(): Promise<ProviderSetupOutcome>
  change(command?: unknown): Promise<ProviderSetupOutcome>
}

export function createProviderSetupClient(
  options: ProviderSetupClientOptions,
): ProviderSetupClient {
  const doFetch = options.fetch ?? fetch

  async function call(method: "GET" | "POST", body?: string): Promise<ProviderSetupOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return { ok: false, message: "El backend no ha arrancado." }
    try {
      const response = await doFetch(new URL(PROVIDER_SETUP_PATH, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(options.timeoutMs ?? PROVIDER_SETUP_TIMEOUT_MS),
      })
      if (!response.ok) {
        return { ok: false, message: "No se pudo consultar la instalación de los proveedores." }
      }
      const { providers } = (await response.json()) as { providers: readonly ProviderSetup[] }
      return { ok: true, providers }
    } catch {
      return { ok: false, message: "No se pudo contactar con el backend." }
    }
  }

  return {
    status: () => call("GET"),
    async change(command) {
      const parsed = parseProviderSetupCommand(command)
      return parsed === undefined
        ? { ok: false, message: "Esta acción del proveedor no existe." }
        : call("POST", JSON.stringify(parsed))
    },
  }
}
