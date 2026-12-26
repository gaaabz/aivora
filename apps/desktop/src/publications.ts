import {
  PUBLICATIONS_BACKEND_REFUSALS,
  type PublicationsOutcome,
  type PublicationsRefusalCode,
  parsePublicationCommand,
  parsePublications,
} from "@aivora/contracts"

export const PUBLICATIONS_PATH = "/publications"
export const PUBLICATIONS_TIMEOUT_MS = 30_000

export interface PublicationsClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface PublicationsClient {
  list(): Promise<PublicationsOutcome>
  change(command?: unknown): Promise<PublicationsOutcome>
}

function refuse(code: PublicationsRefusalCode, message: string): PublicationsOutcome {
  return { ok: false, refusal: { code, message } }
}

async function outcomeOf(response: Response): Promise<PublicationsOutcome> {
  const failed = refuse("publications_failed", "La respuesta de las publicaciones no se pudo leer.")
  let body: { publications?: unknown; error?: unknown; message?: unknown } | null
  try {
    body = (await response.json()) as typeof body
  } catch {
    return failed
  }
  if (response.ok) {
    const parsed = parsePublications(body?.publications)
    return parsed.ok ? { ok: true, publications: parsed.value } : failed
  }
  const code = PUBLICATIONS_BACKEND_REFUSALS.find((candidate) => candidate === body?.error)
  return code !== undefined && typeof body?.message === "string"
    ? refuse(code, body.message)
    : failed
}

export function createPublicationsClient(options: PublicationsClientOptions): PublicationsClient {
  const doFetch = options.fetch ?? fetch

  async function call(method: "GET" | "POST", body?: unknown): Promise<PublicationsOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("no_backend", "El backend no ha arrancado.")
    let response: Response
    try {
      response = await doFetch(new URL(PUBLICATIONS_PATH, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? PUBLICATIONS_TIMEOUT_MS),
      })
    } catch {
      return refuse("backend_unreachable", "No se pudo contactar con el backend.")
    }
    return outcomeOf(response)
  }

  return {
    list: () => call("GET"),
    async change(command) {
      const parsed = parsePublicationCommand(command)
      return parsed.ok ? call("POST", parsed.value) : refuse("malformed_request", parsed.error)
    },
  }
}
