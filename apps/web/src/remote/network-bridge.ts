import {
  type BackendConfig,
  IDEMPOTENCY_HEADER,
  isSessionThreadId,
  type MediaTarget,
  REMOTE_MEDIA_TICKET_PATH,
} from "@aivora/contracts"

import { type AivoraWindowBridge, createBridge } from "../../../desktop/src/bridge.ts"
import * as channels from "../../../desktop/src/channels.ts"
import { createClientsClient } from "../../../desktop/src/clients.ts"
import { createLotesClient } from "../../../desktop/src/lotes.ts"
import { createMemoryClient } from "../../../desktop/src/memory.ts"
import { createProvidersClient } from "../../../desktop/src/providers.ts"
import { createPublicationsClient } from "../../../desktop/src/publications.ts"
import { createSessionCommands, type SessionPost } from "../../../desktop/src/session-commands.ts"
import type { SessionFollowFrame } from "../../../desktop/src/session-frames.ts"
import { createTasksClient } from "../../../desktop/src/tasks.ts"
import { createVideoClient } from "../../../desktop/src/video.ts"

import { followSession, type OnWake } from "./session-stream"

export const ONLY_ON_COMPUTER = "Esto solo está disponible en la PC donde corre Aivora."
export const COMPUTER_UNREACHABLE =
  "No se pudo contactar con la PC. Cuando vuelva la conexión, revisa el chat antes de repetirlo."

const RETRY_MS = [500, 1000, 2000, 4000, 8000]
const SILENCE_MS = 40_000
const POST_TIMEOUT_MS = 30_000
const UPLOAD_BYTES_PER_MS = 50
const UNANSWERED = [502, 503, 504]

export interface NetworkBridgeOptions {
  readonly origin: string
  readonly key: string
  readonly onUnauthorized: () => void
  readonly onWake?: OnWake
  readonly fetch?: typeof fetch
  readonly retryMs?: readonly number[]
}

export function createNetworkBridge(options: NetworkBridgeOptions): AivoraWindowBridge {
  const { origin, key, onUnauthorized, onWake = () => () => undefined } = options
  const retryMs = options.retryMs ?? RETRY_MS
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init))
  const request: typeof fetch = async (input, init) => {
    const response = await doFetch(input, init)
    if (response.status === 401) onUnauthorized()
    return response
  }
  const client = { baseUrl: () => origin, token: () => key, origin: () => origin, fetch: request }
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" }

  const post: SessionPost = async (path, body, read) => {
    const payload = JSON.stringify(body)
    const init = {
      method: "POST",
      headers: { ...headers, [IDEMPOTENCY_HEADER]: crypto.randomUUID() },
      body: payload,
    }
    for (const delay of [0, ...retryMs.slice(0, 3)]) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      try {
        const signal = AbortSignal.timeout(POST_TIMEOUT_MS + payload.length / UPLOAD_BYTES_PER_MS)
        const response = await request(new URL(path, origin), { ...init, signal })
        if (UNANSWERED.includes(response.status)) continue
        const outcome = read(await response.text())
        if (outcome !== undefined) return outcome
        const message = "La PC respondió algo que esta página no puede leer."
        return { ok: false, refusal: { code: "prompt_failed", message } }
      } catch {}
    }
    return { ok: false, refusal: { code: "backend_unreachable", message: COMPUTER_UNREACHABLE } }
  }

  const session = createSessionCommands(post)
  const providers = createProvidersClient(client)
  const clients = createClientsClient(client)
  const lotes = createLotesClient(client)
  const tasks = createTasksClient(client)
  const publications = createPublicationsClient(client)
  const memory = createMemoryClient(client)
  const video = createVideoClient(client)

  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  let following: AbortController | undefined

  const follow = (threadId?: unknown) => {
    following?.abort()
    const lifetime = new AbortController()
    following = lifetime
    const thread = isSessionThreadId(threadId) ? threadId : undefined
    const deliver = (frame: SessionFollowFrame): void => {
      for (const listener of listeners.get(channels.SESSION_EVENTS_CHANNEL) ?? []) {
        listener(thread === undefined ? frame : { ...frame, threadId: thread })
      }
    }
    return followSession(
      { origin, key, request, onWake, retryMs, silenceMs: SILENCE_MS },
      deliver,
      lifetime.signal,
      thread,
    )
  }

  const handlers: Readonly<Record<string, (...args: readonly unknown[]) => unknown>> = {
    [channels.BACKEND_CONFIG_CHANNEL]: (): BackendConfig => ({ baseUrl: origin, token: key }),
    [channels.SESSION_EVENTS_CHANNEL]: follow,
    [channels.SESSION_UNSUBSCRIBE_CHANNEL]: () => following?.abort(),
    [channels.SESSION_PROMPT_CHANNEL]: session.prompt,
    [channels.SESSION_INTERRUPT_CHANNEL]: session.interrupt,
    [channels.SESSION_FORCE_STOP_CHANNEL]: session.forceStop,
    [channels.SESSION_QUEUE_CHANNEL]: session.queue,
    [channels.SESSION_RESPOND_CHANNEL]: session.respond,
    [channels.SESSION_ARCHIVE_CHANNEL]: session.archive,
    [channels.SESSION_DELETE_CHANNEL]: session.remove,
    [channels.SESSION_REVEAL_CHANNEL]: () => window.focus(),
    [channels.PROVIDERS_LIST_CHANNEL]: providers.list,
    [channels.PROVIDERS_REFRESH_CHANNEL]: () => providers.list(),
    [channels.CLIENTS_LIST_CHANNEL]: clients.list,
    [channels.CLIENTS_SAVE_CHANNEL]: clients.save,
    [channels.LOTES_LIST_CHANNEL]: lotes.list,
    [channels.LOTES_CHANGE_CHANNEL]: lotes.change,
    [channels.TASKS_LIST_CHANNEL]: tasks.list,
    [channels.TASKS_CHANGE_CHANNEL]: tasks.change,
    [channels.PUBLICATIONS_LIST_CHANNEL]: publications.list,
    [channels.PUBLICATIONS_CHANGE_CHANNEL]: publications.change,
    [channels.MEMORY_STATUS_CHANNEL]: memory.status,
    [channels.MEMORY_ENTRIES_CHANNEL]: memory.entries,
    [channels.VIDEO_STATUS_CHANNEL]: video.status,
  }

  const bridge = createBridge(
    async (channel, ...args) => {
      const handler = handlers[channel]
      if (handler === undefined) throw new Error(ONLY_ON_COMPUTER)
      return handler(...args)
    },
    (channel, handler) => {
      const known = listeners.get(channel) ?? new Set()
      listeners.set(channel, known.add(handler))
      return () => known.delete(handler)
    },
  )

  return Object.freeze({
    ...bridge,
    mediaUrl: async (target: MediaTarget): Promise<string> => {
      const response = await request(new URL(REMOTE_MEDIA_TICKET_PATH, origin), {
        method: "POST",
        headers,
        body: JSON.stringify(target),
      }).catch(() => undefined)
      const answer = (await response?.json().catch(() => undefined)) as
        | { readonly url?: string; readonly message?: string }
        | undefined
      if (response?.ok !== true || answer?.url === undefined) {
        throw new Error(answer?.message ?? "No se pudo contactar con la PC.")
      }
      return new URL(answer.url, origin).href
    },
  })
}
