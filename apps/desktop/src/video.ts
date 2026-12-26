import { isVideoSuiteAction, type VideoOutcome, type VideoStatus } from "@aivora/contracts"

export const VIDEO_PATH = "/video"
export const VIDEO_TIMEOUT_MS = 30_000

export interface VideoClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface VideoClient {
  status(): Promise<VideoOutcome>
  change(action?: unknown): Promise<VideoOutcome>
}

export function createVideoClient(options: VideoClientOptions): VideoClient {
  const doFetch = options.fetch ?? fetch

  async function call(method: "GET" | "POST", body?: string): Promise<VideoOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return { ok: false, message: "El backend no ha arrancado." }
    try {
      const response = await doFetch(new URL(VIDEO_PATH, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(options.timeoutMs ?? VIDEO_TIMEOUT_MS),
      })
      return response.ok
        ? { ok: true, status: (await response.json()) as VideoStatus }
        : { ok: false, message: "No se pudo consultar el estado de los vídeos." }
    } catch {
      return { ok: false, message: "No se pudo contactar con el backend." }
    }
  }

  return {
    status: () => call("GET"),
    async change(action) {
      return isVideoSuiteAction(action)
        ? call("POST", JSON.stringify({ action }))
        : { ok: false, message: "Esta acción de vídeo no existe." }
    },
  }
}
