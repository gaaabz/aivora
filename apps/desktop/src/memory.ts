import {
  isMemoryAction,
  type MemoryEntriesOutcome,
  type MemoryOutcome,
  type MemoryStatus,
  parseMemoryEntriesRequest,
} from "@aivora/contracts"

export const MEMORY_PATH = "/memory"
export const MEMORY_ENTRIES_PATH = "/memory/entries"
export const MEMORY_OBSIDIAN_PATH = "/memory/obsidian"
export const MEMORY_TIMEOUT_MS = 30_000

export interface MemoryClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface MemoryClient {
  status(): Promise<MemoryOutcome>
  change(action?: unknown): Promise<MemoryOutcome>
  entries(request?: unknown): Promise<MemoryEntriesOutcome>
  setObsidianFolder(folder?: unknown): Promise<MemoryOutcome>
}

export function createMemoryClient(options: MemoryClientOptions): MemoryClient {
  const doFetch = options.fetch ?? fetch

  async function send<T>(
    path: string,
    method: "GET" | "POST" | "PUT",
    body?: string,
  ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; message: string }> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return { ok: false, message: "El backend no ha arrancado." }
    try {
      const response = await doFetch(new URL(path, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(options.timeoutMs ?? MEMORY_TIMEOUT_MS),
      })
      if (response.ok) return { ok: true, value: (await response.json()) as T }
      const refusal =
        response.status === 400 ? ((await response.json()) as { message: string }) : undefined
      return { ok: false, message: refusal?.message ?? "No se pudo consultar la memoria." }
    } catch {
      return { ok: false, message: "No se pudo contactar con el backend." }
    }
  }

  async function call(...request: Parameters<typeof send>): Promise<MemoryOutcome> {
    const answer = await send<MemoryStatus>(...request)
    return answer.ok ? { ok: true, status: answer.value } : answer
  }

  return {
    status: () => call(MEMORY_PATH, "GET"),
    async change(action) {
      return isMemoryAction(action)
        ? call(MEMORY_PATH, "POST", JSON.stringify({ action }))
        : { ok: false, message: "Esta acción de la memoria no existe." }
    },
    async entries(input) {
      const request = parseMemoryEntriesRequest(input)
      if (request === undefined) {
        return { ok: false, message: "Esta petición a la memoria no es válida." }
      }
      const answer = await send<MemoryEntriesOutcome>(
        MEMORY_ENTRIES_PATH,
        "POST",
        JSON.stringify(request),
      )
      return answer.ok ? answer.value : answer
    },
    async setObsidianFolder(folder) {
      return folder === null || typeof folder === "string"
        ? call(MEMORY_OBSIDIAN_PATH, "PUT", JSON.stringify({ folder }))
        : { ok: false, message: "La carpeta no es válida." }
    },
  }
}
