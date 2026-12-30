import { timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { pipeline } from "node:stream/promises"
import {
  BRAND_FONTS_PATH,
  BRAND_PATH,
  BRAND_POSTS_PATH,
  CLIENT_FOLDERS_PATH,
  DICTATION_PATH,
  IDEMPOTENCY_HEADER,
  isSessionThreadId,
  LIBRARY_FILES_PATH,
  LIBRARY_PATH,
  LIBRARY_PHOTO_PATH,
  MAIN_THREAD_ID,
  MENTION_COMMANDS_PATH,
  MENTION_FILES_PATH,
  REMOTE_PATH,
  ROUTINES_PATH,
  SESSION_ATTACHMENTS_PATH,
} from "@aivora/contracts"
import {
  answerBrand,
  answerBrandCommand,
  answerBrandPost,
  answerFontUpload,
  type BrandSurface,
  MAX_BRAND_POST_BYTES,
  MAX_BRAND_REQUEST_BYTES,
  readBrandFont,
} from "./brand/routes.ts"
import type { ClientFolders } from "./client-folder/client-folders.ts"
import { answerClientFolder, MAX_CLIENT_FOLDER_REQUEST_BYTES } from "./client-folder/routes.ts"
import type { ClientsStore } from "./clients/clients-store.ts"
import {
  answerClientSave,
  answerClientsList,
  CLIENTS_PATH,
  MAX_CLIENT_REQUEST_BYTES,
} from "./clients/routes.ts"
import {
  answerAuditQuery,
  answerToolCall,
  bearerTokenOf,
  type HarnessSurface,
  pathnameOf,
  payloadTooLargeAnswer,
  type RouteAnswer,
  readRequestBody,
} from "./harness-routes.ts"
import {
  answerLibraryImport,
  answerLibraryList,
  answerLibraryPhoto,
  answerLibraryRemoval,
  type LibrarySurface,
  MAX_LIBRARY_REQUEST_BYTES,
  openLibraryFile,
} from "./library/routes.ts"
import type { LotesStore } from "./lotes/lotes-store.ts"
import {
  answerLoteChange,
  answerLotesList,
  LOTES_PATH,
  MAX_LOTE_REQUEST_BYTES,
} from "./lotes/routes.ts"
import {
  answerMemoryAction,
  answerMemoryEntries,
  answerMemoryStatus,
  answerObsidianFolder,
  MAX_MEMORY_REQUEST_BYTES,
  MEMORY_ENTRIES_PATH,
  MEMORY_OBSIDIAN_PATH,
  MEMORY_PATH,
  type MemorySurface,
} from "./memory/routes.ts"
import {
  answerMentionCommands,
  answerMentionFiles,
  type MentionsSurface,
} from "./mentions/routes.ts"
import {
  answerProviderSetup,
  answerProviderSetupChange,
  MAX_PROVIDER_SETUP_REQUEST_BYTES,
  PROVIDER_SETUP_PATH,
  type ProviderSetupSurface,
} from "./provider-setup/routes.ts"
import type { ProviderRegistry } from "./providers/registry.ts"
import {
  answerProvidersList,
  answerProvidersRefresh,
  answerProvidersSecretsPut,
  answerProvidersSettingsGet,
  answerProvidersSettingsPut,
  MAX_PROVIDERS_REQUEST_BYTES,
  MAX_PROVIDERS_SETTINGS_REQUEST_BYTES,
  PROVIDERS_PATH,
  PROVIDERS_REFRESH_PATH,
  PROVIDERS_SECRETS_PATH,
  PROVIDERS_SETTINGS_PATH,
  type ProvidersAnswer,
} from "./providers/routes.ts"
import type { Publisher } from "./publications/publisher.ts"
import {
  answerPublicationChange,
  answerPublicationsList,
  MAX_PUBLICATION_REQUEST_BYTES,
  PUBLICATIONS_PATH,
} from "./publications/routes.ts"
import type { RemoteAccess } from "./remote/remote-access.ts"
import { isKnownRoute } from "./remote/route-access.ts"
import {
  answerRemoteCommand,
  answerRemoteStatus,
  MAX_REMOTE_REQUEST_BYTES,
} from "./remote/routes.ts"
import {
  answerRoutineChange,
  answerRoutinesList,
  MAX_ROUTINE_REQUEST_BYTES,
  type Routines,
} from "./routines/routines.ts"
import {
  answerSessionPost,
  isSessionPostPath,
  openSessionEvents,
  parseLastEventId,
  readSessionAttachment,
  type SessionSource,
  sessionPostLimit,
} from "./session/routes.ts"
import {
  answerSessionPrompt,
  MAX_PROMPT_REQUEST_BYTES,
  SESSION_PROMPT_PATH,
  type SessionPromptSource,
} from "./session-prompt.ts"
import {
  openSessionStream,
  SESSION_EVENTS_PATH,
  type SessionEventSource,
} from "./session-stream.ts"
import {
  answerTaskChange,
  answerTasksList,
  MAX_TASK_REQUEST_BYTES,
  TASKS_PATH,
} from "./tasks/routes.ts"
import type { TasksStore } from "./tasks/tasks-store.ts"
import { answerDictation, type Dictation } from "./videos/dictation.ts"
import {
  answerVideoStatus,
  answerVideoSuite,
  MAX_VIDEO_REQUEST_BYTES,
  VIDEO_PATH,
  type VideoSurface,
} from "./videos/routes.ts"

/**
 * The loopback HTTP surface of the backend.
 *
 * Five routes, and no route accepts a client-supplied path or a client-supplied permission:
 *
 *  - `GET /healthz` — the reachability check of this launch,
 *  - `POST /tools/call` — one tool call, answered with the permission gate's own outcome,
 *  - `GET /audit` — what the append-only log holds, in order,
 *  - `GET /session/events` — a live session's stream, as server-sent events (M4),
 *  - `POST /session/prompt` — one text to the running session, answered with the turn's outcome.
 *
 * The tool and audit routes exist only when the launch has a tool surface (`harness` below), and
 * the stream only when it has a session (`session` below); a launch without one serves
 * `GET /healthz` alone and answers 404 to the rest, exactly as it did before they existed. The
 * prompt route is the one exception, and the exception is the point: a launch with no session still
 * answers it, with a refusal naming `no_session_running`, so a window can say why its composer does
 * nothing instead of reading a bare 404.
 *
 * A request succeeds only when both the bearer token of this launch and the request `Origin`
 * match; everything else is a 401. Which routes exist is never decided by the caller: a path that
 * is not one of the five is a 404 whatever credentials the caller carries.
 */

export const HEALTHZ_PATH = "/healthz"
/** The tool-dispatch route of §4 c: one `POST`, one call, the gate's decision as the answer. */
export const TOOLS_CALL_PATH = "/tools/call"
/** §7's "queryable": the append-only log, read and never written. */
export const AUDIT_PATH = "/audit"
/** M4's live stream: one `GET`, every event in order, then the end. */
/** The prompt route: one `POST`, one turn, the session's own outcome as the answer. */
export {
  PROVIDERS_PATH,
  PROVIDERS_REFRESH_PATH,
  PROVIDERS_SECRETS_PATH,
  PROVIDERS_SETTINGS_PATH,
  SESSION_EVENTS_PATH,
  SESSION_PROMPT_PATH,
}

const HEALTHZ_BODY = "pong"
const UNAUTHORIZED_BODY = "unauthorized"
const NOT_FOUND_BODY = "not found"
const INTERNAL_ERROR_BODY = "internal error"
const TEXT_PLAIN = "text/plain; charset=utf-8"
const APPLICATION_JSON = "application/json; charset=utf-8"
const HEARTBEAT_MS = 15_000
const KEPT_ANSWERS = 200
const ANSWER_WITHIN_MS = 10_000
const STILL_WORKING: RouteAnswer = { status: 202, body: "{}" }
const UNAUTHORIZED_HEADERS = { "www-authenticate": 'Bearer realm="aivora"' }

/** What a launch may dispatch and where its audit lives, re-exported for the boot code and tests. */
export type { HarnessSurface }

export interface BackendServerOptions {
  readonly token: string
  readonly answerWithinMs?: number
  readonly allowedOrigins: readonly string[]
  /** Always loopback; declared so the bind cannot silently widen. */
  readonly host?: string
  /**
   * The tool and audit surface this launch serves. Absent means the two harness routes do not
   * exist for this launch: nothing was granted, so there is nothing to dispatch or to query.
   */
  readonly harness?: HarnessSurface
  /**
   * The session this launch is running, whose stream the window follows and whose one turn the
   * prompt route starts (M4). Absent means no session is running: the stream route does not exist
   * and answers 404 like the others, and the prompt route refuses with `no_session_running`.
   */
  readonly session?: SessionEventSource & SessionPromptSource
  readonly providers?: ProviderRegistry
  readonly orchestrator?: SessionSource
  readonly clients?: ClientsStore
  readonly clientFolders?: ClientFolders
  readonly lotes?: LotesStore
  readonly library?: LibrarySurface
  readonly mentions?: MentionsSurface
  readonly brand?: BrandSurface
  readonly tasks?: TasksStore
  readonly routines?: Routines
  readonly publications?: Publisher
  readonly videos?: VideoSurface
  readonly dictation?: Dictation
  readonly memory?: MemorySurface
  readonly providerSetup?: ProviderSetupSurface
  readonly remote?: RemoteAccess
}

export interface BackendServer {
  readonly port: number
  readonly host: string
  close(): Promise<void>
}

/** Constant-time token comparison that does not leak the expected length early. */
function tokenMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8")
  const b = Buffer.from(provided, "utf8")
  if (a.length !== b.length) {
    // Still touch the comparison so a length miss costs the same as a value miss.
    timingSafeEqual(a, a)
    return false
  }
  return timingSafeEqual(a, b)
}

function createHandler(options: BackendServerOptions) {
  const allowedOrigins = new Set(options.allowedOrigins)
  const harness = options.harness
  const session = options.session
  const providers = options.providers
  const orchestrator = options.orchestrator
  const clients = options.clients
  const clientFolders = options.clientFolders
  const lotes = options.lotes
  const library = options.library
  const mentions = options.mentions
  const brand = options.brand
  const tasks = options.tasks
  const routines = options.routines
  const publications = options.publications
  const videos = options.videos
  const dictation = options.dictation
  const memory = options.memory
  const providerSetup = options.providerSetup
  const remote = options.remote

  const answers = new Map<string, Promise<RouteAnswer>>()
  const answerOnce = (
    key: string | string[] | undefined,
    pathname: string,
    answer: () => Promise<RouteAnswer>,
  ): Promise<RouteAnswer> => {
    if (typeof key !== "string") return answer()
    const id = `${pathname} ${key}`
    const pending = answers.get(id) ?? answer()
    answers.set(id, pending)
    const [oldest] = answers.keys()
    if (answers.size > KEPT_ANSWERS && oldest !== undefined) answers.delete(oldest)
    let timer: ReturnType<typeof setTimeout> | undefined
    const working = new Promise<RouteAnswer>((resolve) => {
      timer = setTimeout(resolve, options.answerWithinMs ?? ANSWER_WITHIN_MS, STILL_WORKING)
    })
    return Promise.race([pending, working]).finally(() => clearTimeout(timer))
  }

  return function handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    viaRemote = false,
  ): void {
    const origin = request.headers.origin
    const allowedOrigin =
      typeof origin === "string" && allowedOrigins.has(origin) ? origin : undefined
    const cors =
      allowedOrigin === undefined
        ? {}
        : { "access-control-allow-origin": allowedOrigin, vary: "origin" }

    const send = (
      status: number,
      body: string,
      extra: Record<string, string> = {},
      contentType: string = TEXT_PLAIN,
    ): void => {
      response.writeHead(status, {
        "cache-control": "no-store",
        "content-type": contentType,
        ...cors,
        ...extra,
      })
      response.end(body)
    }

    /** One place for the credential check every route shares; no route decides it differently. */
    const authorized = (): boolean => {
      if (viaRemote) return true
      const provided = bearerTokenOf(request)
      return (
        allowedOrigin !== undefined &&
        provided !== undefined &&
        tokenMatches(options.token, provided)
      )
    }

    const refuseUnauthorized = (): void => send(401, UNAUTHORIZED_BODY, UNAUTHORIZED_HEADERS)

    /** A preflight is answered for the methods one route allows, and only from an allowed Origin. */
    const preflight = (methods: string): void => {
      if (allowedOrigin === undefined) {
        refuseUnauthorized()
        return
      }
      send(204, "", {
        "access-control-allow-methods": methods,
        "access-control-allow-headers": "authorization, content-type",
        "access-control-max-age": "600",
      })
    }

    /** §7's query route: read only, and the log is the only source it has. */
    const serveAudit = (surface: HarnessSurface): void => {
      if (request.method === "OPTIONS") {
        preflight("GET, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "GET") {
        send(405, "method not allowed", { allow: "GET, OPTIONS" })
        return
      }
      const answer = answerAuditQuery(surface)
      send(answer.status, answer.body, {}, APPLICATION_JSON)
    }

    /** §4 c's dispatch route: the body is read, then the gate decides; this only relays it. */
    const serveToolCall = async (surface: HarnessSurface): Promise<void> => {
      if (request.method === "OPTIONS") {
        preflight("POST, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "POST") {
        send(405, "method not allowed", { allow: "POST, OPTIONS" })
        return
      }

      const body = await readRequestBody(request)
      if (!body.ok) {
        // The caller is gone: there is no one left to read a refusal.
        if (body.reason === "aborted") return
        const answer = payloadTooLargeAnswer()
        send(answer.status, answer.body, {}, APPLICATION_JSON)
        return
      }

      const answer = await answerToolCall(surface, body.body)
      send(answer.status, answer.body, {}, APPLICATION_JSON)
    }

    /**
     * M4: one session's stream. Same credentials as every other route, one method, and no way to
     * name a session: the route serves the session this launch is running, or 404 when there is
     * none. The response stays open until the session ends, then the stream closes itself.
     */
    const serveSessionEvents = (source: SessionEventSource): void => {
      if (request.method === "OPTIONS") {
        preflight("GET, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "GET") {
        send(405, "method not allowed", { allow: "GET, OPTIONS" })
        return
      }

      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "text/event-stream; charset=utf-8",
        connection: "keep-alive",
        ...cors,
      })
      // Flushed now: an event stream with nothing to say yet must still announce itself, so a
      // follower sees an open 200 rather than a request that has not answered.
      response.flushHeaders()
      const release = openSessionStream(source, {
        write: (chunk) => {
          if (!response.writableEnded) response.write(chunk)
        },
        end: () => {
          if (!response.writableEnded) response.end()
        },
      })
      // A client that leaves stops the subscription: a dead response is never written to again.
      response.once("close", release)
    }

    /**
     * The prompt route: the one way a text starts a turn. Same credentials as every other route,
     * one method, and no way to name a session — the route prompts the session this launch runs,
     * or refuses with `no_session_running` when the launch started none.
     */
    const servePost = async (
      limit: number,
      answerBody: (body: string) => Promise<RouteAnswer>,
    ): Promise<void> => {
      if (request.method === "OPTIONS") {
        preflight("POST, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "POST") {
        send(405, "method not allowed", { allow: "POST, OPTIONS" })
        return
      }

      const body = await readRequestBody(request, limit)
      if (!body.ok) {
        // The caller is gone: there is no one left to read a refusal.
        if (body.reason === "aborted") return
        const answer = payloadTooLargeAnswer(limit)
        send(answer.status, answer.body, {}, APPLICATION_JSON)
        return
      }

      const answer = await answerBody(body.body)
      send(answer.status, answer.body, {}, APPLICATION_JSON)
    }

    const serveSessionPrompt = (): Promise<void> =>
      servePost(MAX_PROMPT_REQUEST_BYTES, (body) => answerSessionPrompt(session, body))

    const serveOrchestratorEvents = (source: SessionSource): void => {
      if (request.method === "OPTIONS") {
        preflight("GET, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "GET") {
        send(405, "method not allowed", { allow: "GET, OPTIONS" })
        return
      }
      const threadId =
        new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("thread") ?? MAIN_THREAD_ID
      if (!isSessionThreadId(threadId)) {
        send(400, "malformed thread")
        return
      }
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "text/event-stream; charset=utf-8",
        connection: "keep-alive",
        ...cors,
      })
      response.flushHeaders()
      const lastEventId = request.headers["last-event-id"]
      const release = openSessionEvents(
        source,
        parseLastEventId(typeof lastEventId === "string" ? lastEventId : undefined),
        (chunk) => {
          if (!response.writableEnded) response.write(chunk)
        },
        threadId,
      )
      const heartbeat = viaRemote
        ? setInterval(() => response.write(":\n\n"), HEARTBEAT_MS)
        : undefined
      response.once("close", () => {
        clearInterval(heartbeat)
        release()
      })
    }

    const serveProviderRoute = async (
      methods: readonly string[],
      limit: number,
      answerFor: (method: string, rawBody: string) => Promise<ProvidersAnswer> | ProvidersAnswer,
    ): Promise<void> => {
      const allow = `${methods.join(", ")}, OPTIONS`
      if (request.method === "OPTIONS") {
        preflight(allow)
        return
      }
      if (!viaRemote) {
        const provided = bearerTokenOf(request)
        if (provided === undefined || !tokenMatches(options.token, provided)) {
          refuseUnauthorized()
          return
        }
        if (allowedOrigin === undefined) {
          send(403, "forbidden")
          return
        }
      }
      const method = request.method ?? ""
      if (!methods.includes(method)) {
        send(405, "method not allowed", { allow })
        return
      }
      let rawBody = ""
      if (method !== "GET") {
        const body = await readRequestBody(request, limit)
        if (!body.ok) {
          if (body.reason === "aborted") return
          const answer = payloadTooLargeAnswer(limit)
          send(answer.status, answer.body, {}, APPLICATION_JSON)
          return
        }
        rawBody = body.body
      }
      const answer = await answerFor(method, rawBody)
      send(answer.status, answer.body, {}, APPLICATION_JSON)
    }

    const serveLibraryFile = async (surface: LibrarySurface, photo: boolean): Promise<void> => {
      if (request.method === "OPTIONS") {
        preflight("GET, POST, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      const query = new URL(request.url ?? "/", "http://127.0.0.1").searchParams
      if (request.method === "POST") {
        const gone = new AbortController()
        response.once("close", () => gone.abort())
        if (photo) {
          const answer = await answerLibraryPhoto(surface, request, gone.signal)
          if ("status" in answer) send(answer.status, answer.body, {}, APPLICATION_JSON)
          else {
            response.writeHead(200, {
              "cache-control": "no-store",
              "content-type": "image/png",
              ...cors,
            })
            response.end(answer)
          }
          return
        }
        const answer = await answerLibraryImport(surface, query, request, {
          signal: gone.signal,
          onProgress: (progress) => {
            if (!response.headersSent) {
              response.writeHead(200, {
                "cache-control": "no-store",
                "content-type": "application/x-ndjson",
                ...cors,
              })
            }
            response.write(`${JSON.stringify({ progress })}\n`)
          },
        })
        if (response.headersSent) response.end(answer.body)
        else send(answer.status, answer.body, {}, APPLICATION_JSON)
        return
      }
      if (photo || request.method !== "GET") {
        send(405, "method not allowed", { allow: photo ? "POST, OPTIONS" : "GET, POST, OPTIONS" })
        return
      }
      const file = await openLibraryFile(surface, query)
      if (file === undefined) {
        send(404, NOT_FOUND_BODY)
        return
      }
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": file.mime,
        "content-length": file.size,
        "x-content-type-options": "nosniff",
        ...cors,
      })
      await pipeline(file.data, response).catch(() => response.destroy())
    }

    const serveDictation = async (surface: Dictation): Promise<void> => {
      if (request.method === "OPTIONS") {
        preflight("POST, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "POST") {
        send(405, "method not allowed", { allow: "POST, OPTIONS" })
        return
      }
      const gone = new AbortController()
      response.once("close", () => gone.abort())
      const answer = await answerDictation(surface, request, gone.signal)
      send(answer.status, answer.body, {}, APPLICATION_JSON)
    }

    const queryOf = (): URLSearchParams =>
      new URL(request.url ?? "/", "http://127.0.0.1").searchParams

    const serveBrandFont = async (surface: BrandSurface): Promise<void> => {
      if (request.method === "OPTIONS") {
        preflight("GET, POST, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method === "POST") {
        const answer = await answerFontUpload(surface, queryOf(), request)
        send(answer.status, answer.body, {}, APPLICATION_JSON)
        return
      }
      if (request.method !== "GET") {
        send(405, "method not allowed", { allow: "GET, POST, OPTIONS" })
        return
      }
      const font = readBrandFont(surface, queryOf())
      if (font === undefined) {
        send(404, NOT_FOUND_BODY)
        return
      }
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "application/octet-stream",
        "content-length": font.length,
        "x-content-type-options": "nosniff",
        ...cors,
      })
      response.end(font)
    }

    const serveSessionAttachment = (source: SessionSource): void => {
      if (request.method === "OPTIONS") {
        preflight("GET, OPTIONS")
        return
      }
      if (!authorized()) {
        refuseUnauthorized()
        return
      }
      if (request.method !== "GET") {
        send(405, "method not allowed", { allow: "GET, OPTIONS" })
        return
      }
      const image = readSessionAttachment(source, queryOf())
      if (image === undefined) {
        send(404, NOT_FOUND_BODY)
        return
      }
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "application/octet-stream",
        "content-length": image.length,
        "x-content-type-options": "nosniff",
        ...cors,
      })
      response.end(image)
    }

    const serveProviders = (registry: ProviderRegistry, refresh: boolean): Promise<void> =>
      serveProviderRoute(
        refresh ? ["POST"] : ["GET"],
        MAX_PROVIDERS_REQUEST_BYTES,
        (method, rawBody) =>
          method === "GET"
            ? answerProvidersList(registry)
            : answerProvidersRefresh(registry, rawBody),
      )

    const serveHealthz = (): void => {
      if (request.method === "OPTIONS") {
        if (allowedOrigin === undefined) {
          refuseUnauthorized()
          return
        }
        send(204, "", {
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "authorization",
          "access-control-max-age": "600",
        })
        return
      }

      if (request.method !== "GET") {
        send(405, "method not allowed", { allow: "GET, OPTIONS" })
        return
      }

      if (!authorized()) {
        refuseUnauthorized()
        return
      }

      send(200, HEALTHZ_BODY)
    }

    const pathname = pathnameOf(request)
    const route = (): Promise<void> => {
      if (!isKnownRoute(pathname)) {
        send(404, NOT_FOUND_BODY)
        return Promise.resolve()
      }
      if (pathname === HEALTHZ_PATH) {
        serveHealthz()
        return Promise.resolve()
      }
      if (harness !== undefined && pathname === TOOLS_CALL_PATH) return serveToolCall(harness)
      if (harness !== undefined && pathname === AUDIT_PATH) {
        serveAudit(harness)
        return Promise.resolve()
      }
      if (orchestrator !== undefined && isSessionPostPath(pathname)) {
        return servePost(sessionPostLimit(pathname), (body) =>
          answerOnce(request.headers[IDEMPOTENCY_HEADER], pathname, () =>
            answerSessionPost(orchestrator, pathname, body),
          ),
        )
      }
      if (orchestrator !== undefined && pathname === SESSION_EVENTS_PATH) {
        serveOrchestratorEvents(orchestrator)
        return Promise.resolve()
      }
      if (orchestrator !== undefined && pathname === SESSION_ATTACHMENTS_PATH) {
        serveSessionAttachment(orchestrator)
        return Promise.resolve()
      }
      // Served whether or not a session exists: a launch without one refuses legibly instead of
      // answering the 404 the rest of the surface gives.
      if (pathname === SESSION_PROMPT_PATH) return serveSessionPrompt()
      if (mentions !== undefined && pathname === MENTION_FILES_PATH) {
        return serveProviderRoute(["GET"], 0, () => answerMentionFiles(mentions, queryOf()))
      }
      if (mentions !== undefined && pathname === MENTION_COMMANDS_PATH) {
        return serveProviderRoute(["GET"], 0, () => answerMentionCommands(mentions, queryOf()))
      }
      if (providers !== undefined && pathname === PROVIDERS_PATH) {
        return serveProviders(providers, false)
      }
      if (providers !== undefined && pathname === PROVIDERS_REFRESH_PATH) {
        return serveProviders(providers, true)
      }
      if (providers !== undefined && pathname === PROVIDERS_SETTINGS_PATH) {
        return serveProviderRoute(
          ["GET", "PUT"],
          MAX_PROVIDERS_SETTINGS_REQUEST_BYTES,
          (method, rawBody) =>
            method === "GET"
              ? answerProvidersSettingsGet(providers)
              : answerProvidersSettingsPut(providers, rawBody),
        )
      }
      if (providers !== undefined && pathname === PROVIDERS_SECRETS_PATH) {
        return serveProviderRoute(
          ["PUT"],
          MAX_PROVIDERS_SETTINGS_REQUEST_BYTES,
          (_method, rawBody) => answerProvidersSecretsPut(providers, rawBody),
        )
      }
      if (clients !== undefined && pathname === CLIENTS_PATH) {
        return serveProviderRoute(["GET", "PUT"], MAX_CLIENT_REQUEST_BYTES, (method, rawBody) =>
          method === "GET"
            ? answerClientsList(clients)
            : answerClientSave(clients, rawBody, viaRemote),
        )
      }
      if (clientFolders !== undefined && pathname === CLIENT_FOLDERS_PATH) {
        return serveProviderRoute(["POST"], MAX_CLIENT_FOLDER_REQUEST_BYTES, (_method, rawBody) =>
          answerClientFolder(clientFolders, rawBody),
        )
      }
      if (lotes !== undefined && pathname === LOTES_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_LOTE_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerLotesList(lotes) : answerLoteChange(lotes, rawBody),
        )
      }
      if (library !== undefined && pathname === LIBRARY_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_LIBRARY_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerLibraryList(library) : answerLibraryRemoval(library, rawBody),
        )
      }
      if (
        library !== undefined &&
        (pathname === LIBRARY_FILES_PATH || pathname === LIBRARY_PHOTO_PATH)
      ) {
        return serveLibraryFile(library, pathname === LIBRARY_PHOTO_PATH)
      }
      if (brand !== undefined && pathname === BRAND_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_BRAND_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerBrand(brand, queryOf()) : answerBrandCommand(brand, rawBody),
        )
      }
      if (brand !== undefined && library !== undefined && pathname === BRAND_POSTS_PATH) {
        return serveProviderRoute(["POST"], MAX_BRAND_POST_BYTES, (_method, rawBody) =>
          answerBrandPost(brand, library.store, rawBody),
        )
      }
      if (brand !== undefined && pathname === BRAND_FONTS_PATH) return serveBrandFont(brand)
      if (tasks !== undefined && pathname === TASKS_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_TASK_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerTasksList(tasks) : answerTaskChange(tasks, rawBody),
        )
      }
      if (routines !== undefined && pathname === ROUTINES_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_ROUTINE_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerRoutinesList(routines) : answerRoutineChange(routines, rawBody),
        )
      }
      if (publications !== undefined && pathname === PUBLICATIONS_PATH) {
        return serveProviderRoute(
          ["GET", "POST"],
          MAX_PUBLICATION_REQUEST_BYTES,
          (method, rawBody) =>
            method === "GET"
              ? answerPublicationsList(publications)
              : answerPublicationChange(publications, rawBody),
        )
      }
      if (videos !== undefined && pathname === VIDEO_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_VIDEO_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerVideoStatus(videos) : answerVideoSuite(videos, rawBody),
        )
      }
      if (dictation !== undefined && pathname === DICTATION_PATH) return serveDictation(dictation)
      if (memory !== undefined && pathname === MEMORY_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_MEMORY_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerMemoryStatus(memory) : answerMemoryAction(memory, rawBody),
        )
      }
      if (memory !== undefined && pathname === MEMORY_ENTRIES_PATH) {
        return serveProviderRoute(["POST"], MAX_MEMORY_REQUEST_BYTES, (_method, rawBody) =>
          answerMemoryEntries(memory, rawBody),
        )
      }
      if (memory !== undefined && pathname === MEMORY_OBSIDIAN_PATH) {
        return serveProviderRoute(["PUT"], MAX_MEMORY_REQUEST_BYTES, (_method, rawBody) =>
          answerObsidianFolder(memory, rawBody),
        )
      }
      if (providerSetup !== undefined && pathname === PROVIDER_SETUP_PATH) {
        return serveProviderRoute(
          ["GET", "POST"],
          MAX_PROVIDER_SETUP_REQUEST_BYTES,
          (method, rawBody) =>
            method === "GET"
              ? answerProviderSetup(providerSetup)
              : answerProviderSetupChange(providerSetup, rawBody),
        )
      }
      if (remote !== undefined && pathname === REMOTE_PATH) {
        return serveProviderRoute(["GET", "POST"], MAX_REMOTE_REQUEST_BYTES, (method, rawBody) =>
          method === "GET" ? answerRemoteStatus(remote) : answerRemoteCommand(remote, rawBody),
        )
      }
      if (session !== undefined && pathname === SESSION_EVENTS_PATH) {
        serveSessionEvents(session)
        return Promise.resolve()
      }
      send(404, NOT_FOUND_BODY)
      return Promise.resolve()
    }

    void route().catch(() => {
      // A dispatch that threw, or a result JSON cannot carry: the caller learns nothing beyond
      // "the harness failed", and no error text (which may quote a value) reaches the wire.
      if (response.headersSent) {
        response.end()
        return
      }
      send(500, INTERNAL_ERROR_BODY)
    })
  }
}

export async function startServer(options: BackendServerOptions): Promise<BackendServer> {
  const host = options.host ?? "127.0.0.1"
  const handler = createHandler(options)
  const server = createServer((request, response) => handler(request, response))
  options.remote?.serve(handler)

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    // Port 0: the OS picks the ephemeral port, announced to main over IPC.
    server.listen(0, host, () => {
      server.removeListener("error", reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo

  return {
    host,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}
