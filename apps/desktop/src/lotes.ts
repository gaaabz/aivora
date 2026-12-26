import {
  LOTES_BACKEND_REFUSALS,
  type LotesOutcome,
  type LotesRefusalCode,
  parseLoteCommand,
  parseLotesSnapshot,
} from "@aivora/contracts"

export const LOTES_PATH = "/lotes"
export const LOTES_TIMEOUT_MS = 30_000

export interface LotesClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface LotesClient {
  list(): Promise<LotesOutcome>
  change(command?: unknown): Promise<LotesOutcome>
}

function refuse(code: LotesRefusalCode, message: string): LotesOutcome {
  return { ok: false, refusal: { code, message } }
}

async function outcomeOf(response: Response): Promise<LotesOutcome> {
  const failed = refuse("lotes_failed", "La respuesta de los lotes no se pudo leer.")
  let body: { error?: unknown; message?: unknown } | null
  try {
    body = (await response.json()) as typeof body
  } catch {
    return failed
  }
  if (response.ok) {
    const parsed = parseLotesSnapshot(body)
    return parsed.ok ? { ok: true, ...parsed.value } : failed
  }
  const code = LOTES_BACKEND_REFUSALS.find((candidate) => candidate === body?.error)
  return code !== undefined && typeof body?.message === "string"
    ? refuse(code, body.message)
    : failed
}

export function createLotesClient(options: LotesClientOptions): LotesClient {
  const doFetch = options.fetch ?? fetch

  async function call(method: "GET" | "POST", body?: unknown): Promise<LotesOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("no_backend", "El backend no ha arrancado.")
    let response: Response
    try {
      response = await doFetch(new URL(LOTES_PATH, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? LOTES_TIMEOUT_MS),
      })
    } catch {
      return refuse("backend_unreachable", "No se pudo contactar con el backend.")
    }
    return outcomeOf(response)
  }

  return {
    list: () => call("GET"),
    async change(command) {
      const parsed = parseLoteCommand(command)
      return parsed.ok ? call("POST", parsed.value) : refuse("malformed_request", parsed.error)
    },
  }
}
