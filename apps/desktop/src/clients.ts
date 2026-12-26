import {
  type ClientsOutcome,
  type ClientsRefusalCode,
  parseClientDraft,
  parseClients,
} from "@aivora/contracts"

export const CLIENTS_PATH = "/clients"
export const CLIENTS_TIMEOUT_MS = 30_000

const REFUSAL_CODES: readonly ClientsRefusalCode[] = [
  "malformed_request",
  "unknown_client",
  "clients_failed",
]

export interface ClientsClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface ClientsClient {
  list(): Promise<ClientsOutcome>
  save(draft?: unknown): Promise<ClientsOutcome>
}

function refuse(code: ClientsRefusalCode, message: string): ClientsOutcome {
  return { ok: false, refusal: { code, message } }
}

async function outcomeOf(response: Response): Promise<ClientsOutcome> {
  const failed = refuse("clients_failed", "La respuesta de los clientes no se pudo leer.")
  let body: { clients?: unknown; error?: unknown; message?: unknown } | null
  try {
    body = (await response.json()) as typeof body
  } catch {
    return failed
  }
  if (response.ok) {
    const parsed = parseClients(body?.clients)
    return parsed.ok ? { ok: true, clients: parsed.value } : failed
  }
  const code = REFUSAL_CODES.find((candidate) => candidate === body?.error)
  return code !== undefined && typeof body?.message === "string"
    ? refuse(code, body.message)
    : failed
}

export function createClientsClient(options: ClientsClientOptions): ClientsClient {
  const doFetch = options.fetch ?? fetch

  async function call(method: "GET" | "PUT", body?: unknown): Promise<ClientsOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("no_backend", "El backend no ha arrancado.")
    let response: Response
    try {
      response = await doFetch(new URL(CLIENTS_PATH, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? CLIENTS_TIMEOUT_MS),
      })
    } catch {
      return refuse("backend_unreachable", "No se pudo contactar con el backend.")
    }
    return outcomeOf(response)
  }

  return {
    list: () => call("GET"),
    async save(draft) {
      const parsed = parseClientDraft(draft)
      return parsed.ok ? call("PUT", parsed.value) : refuse("malformed_request", parsed.error)
    },
  }
}
