import { parseRemoteCommand, REMOTE_PATH, type RemoteOutcome } from "@aivora/contracts"

export const REMOTE_TIMEOUT_MS = 90_000

export interface RemoteClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly fetch?: typeof fetch
}

export interface RemoteClient {
  status(): Promise<RemoteOutcome>
  change(command?: unknown): Promise<RemoteOutcome>
}

export function createRemoteClient(options: RemoteClientOptions): RemoteClient {
  const doFetch = options.fetch ?? fetch

  async function send(body?: string): Promise<RemoteOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return { ok: false, message: "El backend no ha arrancado." }
    try {
      const response = await doFetch(new URL(REMOTE_PATH, baseUrl), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      })
      if (response.ok || response.status === 400 || response.status === 409) {
        return (await response.json()) as RemoteOutcome
      }
      return { ok: false, message: "No se pudo consultar el acceso remoto." }
    } catch {
      return { ok: false, message: "No se pudo contactar con el backend." }
    }
  }

  return {
    status: () => send(),
    async change(input) {
      const command = parseRemoteCommand(input)
      return command.ok
        ? send(JSON.stringify(command.value))
        : { ok: false, message: command.error }
    },
  }
}
