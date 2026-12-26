import { type ClientRequest, request as httpRequest, type IncomingMessage } from "node:http"
import type {
  AcpNotification,
  ContextUsage,
  ProviderEvent,
  ProviderFailure,
  ProviderId,
  ProviderRun,
  ProviderStatus,
  RequestResolution,
  RunStatus,
  SessionEndReason,
  SessionOutcome,
  SessionThreadSummary,
  TurnItem,
  UsageLimitWindow,
} from "@aivora/contracts"
import { isSessionThreadId } from "@aivora/contracts"

/**
 * M4: the one connection that follows a session, held by main — and it pushes.
 *
 * The renderer owns no socket. It asks main to follow the session; main sends this launch's bearer
 * and the renderer Origin to the backend's event route, reads the server-sent events in arrival
 * order, and hands each one to its subscription the moment it parses — one frame per notification,
 * numbered by delivery. A live session never ends, so a follower that answered once, at the end,
 * would answer a window that never sees a row: this module grew a subscription for exactly that.
 * The terminal facts still arrive, as frames of their own: the `session.end` frame, or the refusal
 * that says why the stream failed after it opened. A follow that cannot happen at all is a legible
 * refusal from `established`, never an empty stream — the window is always told, in one closed set
 * of codes.
 *
 * ## Mirrored, not shared
 *
 * The backend's route path and the four shapes below live here because `packages/contracts` is
 * another writer's surface in this milestone: this file mirrors `/session/events` and the frame
 * vocabulary the backend server's `session-stream.ts` defines. When the two are unified in the
 * contracts package, this module's local copies are what goes away.
 */

/** The backend route this follows; the same path `apps/backend/src/session-stream.ts` serves. */
export const SESSION_EVENTS_PATH = "/session/events"

/** The terminal frame: how the session ended, in `session.end`'s own vocabulary. */
export interface SessionFollowEnd {
  readonly sessionId: string
  readonly outcome: SessionOutcome
  readonly reason: SessionEndReason
  readonly detail: string
}

/** Why a follow could not happen. Every code is a fact about this launch, not a guess. */
export type SessionFollowRefusalCode =
  | "no_session_running"
  | "backend_unreachable"
  | "stream_failed"

export interface SessionFollowRefusal {
  readonly code: SessionFollowRefusalCode
  readonly message: string
}

export interface ProviderSnapshotState {
  readonly items: readonly TurnItem[]
  readonly runs: Readonly<
    Record<
      string,
      {
        readonly id: string
        readonly status: RunStatus
        readonly startedAt: null
        readonly endedAt: null
        readonly providerId?: ProviderId
        readonly instanceId?: string
        readonly failure?: ProviderFailure
      }
    >
  >
  readonly runOrder: readonly string[]
  readonly lastSeq: number
  readonly requests: Readonly<Record<string, RequestResolution>>
  readonly usage: ContextUsage | null
  readonly limits: readonly UsageLimitWindow[]
  readonly provider: ProviderStatus | null
}

/**
 * One frame the subscription delivers.
 *
 * `sequence` is the delivery order, counting from 1: it is what "in order, no duplicate, no gap"
 * means for a consumer, so the window can prove it instead of trusting the network.
 */
export type SessionFollowFrame =
  | { readonly type: "event"; readonly sequence: number; readonly event: AcpNotification }
  | { readonly type: "provider-event"; readonly event: ProviderEvent }
  | { readonly type: "provider-snapshot"; readonly state: ProviderSnapshotState }
  | { readonly type: "threads"; readonly threads: readonly SessionThreadSummary[] }
  | { readonly type: "end"; readonly end: SessionFollowEnd }
  | { readonly type: "refusal"; readonly refusal: SessionFollowRefusal }

/**
 * What a subscriber is told when it subscribes: the stream is open — frames may already be on their
 * way, and one of them is the terminal frame — or why there is no stream to follow.
 */
export type SessionSubscribeOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly refusal: SessionFollowRefusal }

/**
 * The window's one way to follow a session: one method, no socket, and one channel main pushes on
 * (see `./channels.ts`). `stop` is the unsubscribe — after it, main delivers nothing more.
 */
export interface SessionBridge {
  /** Asks main to follow the session; every frame is handed to `onFrame` as it arrives. */
  follow(
    onFrame: (frame: SessionFollowFrame) => void,
    threadId?: string,
  ): Promise<SessionSubscribeOutcome>
  /** Ends the subscription: main closes its stream and stops delivering frames. */
  stop(): Promise<void>
}

/** One subscription, owned by the renderer asking and stopped by it leaving. */
export interface SessionSubscription {
  /**
   * Resolves once the stream is open — frames may arrive before it does, in which case they are
   * delivered first and this promise is the acknowledgement, never a gate — or with the refusal.
   */
  readonly established: Promise<SessionSubscribeOutcome>
  /** Ends the subscription. No frame is delivered after this returns. Idempotent. */
  stop(): void
}

export interface SessionFollowerOptions {
  /** This launch's loopback base URL, or `undefined` before the backend has started. */
  readonly baseUrl: () => string | undefined
  /** This launch's bearer, sent as `Authorization`. Never logged. */
  readonly token: () => string
  /** The renderer's Origin, so the backend's allowlist answers as it does for the renderer. */
  readonly origin: () => string
  /** Where a failed follow is reported. Defaults to silence: the caller also gets the refusal. */
  readonly onLog?: (line: string) => void
}

/** Main's side: one subscription per window, and the frames go to that window. */
export interface SessionFollower {
  subscribe(onFrame: (frame: SessionFollowFrame) => void, threadId?: string): SessionSubscription
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** One server-sent event frame, as the wire carries it. */
interface Frame {
  readonly event?: string
  readonly data: string
}

/** Splits what arrived into whole frames; the trailing partial block stays buffered. */
function parseFrames(text: string): { readonly frames: readonly Frame[]; readonly rest: string } {
  const blocks = text.split("\n\n")
  const rest = blocks.pop() ?? ""
  const frames: Frame[] = []
  for (const block of blocks) {
    let event: string | undefined
    let data = ""
    for (const line of block.split("\n")) {
      if (line.length === 0 || line.startsWith(":")) continue
      const separator = line.indexOf(":")
      if (separator === -1) continue
      const field = line.slice(0, separator)
      const value = line.slice(separator + 1).replace(/^ /, "")
      if (field === "event") event = value
      else if (field === "data") data = data.length === 0 ? value : `${data}\n${value}`
    }
    frames.push(event === undefined ? { data } : { event, data })
  }
  return { frames, rest }
}

/** A frame's payload, or `undefined` when it is not the object this app expected. */
function payloadOf(data: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(data)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function eventOf(data: string): AcpNotification | undefined {
  const payload = payloadOf(data)
  return typeof payload?.method === "string" ? (payload as unknown as AcpNotification) : undefined
}

function providerEventOf(data: string): ProviderEvent | undefined {
  const payload = payloadOf(data)
  return typeof payload?.type === "string" && typeof payload.seq === "number"
    ? (payload as unknown as ProviderEvent)
    : undefined
}

function snapshotOf(data: string): ProviderSnapshotState | undefined {
  const payload = payloadOf(data)
  if (payload === undefined) return undefined
  const { seq, runs, items } = payload
  if (typeof seq !== "number" || !Array.isArray(runs) || !Array.isArray(items)) return undefined
  const known = runs as readonly ProviderRun[]
  return {
    items: items as readonly TurnItem[],
    runs: Object.fromEntries(
      known.map((run) => [
        run.id,
        {
          id: run.id,
          status: run.status,
          startedAt: null,
          endedAt: null,
          ...(typeof run.providerId === "string" ? { providerId: run.providerId } : {}),
          ...(typeof run.instanceId === "string" ? { instanceId: run.instanceId } : {}),
          ...(run.failure === undefined ? {} : { failure: run.failure }),
        },
      ]),
    ),
    runOrder: known.map((run) => run.id),
    lastSeq: seq,
    requests: {},
    usage: null,
    limits: [],
    provider: null,
  }
}

function threadsOf(data: string): readonly SessionThreadSummary[] | undefined {
  try {
    const parsed: unknown = JSON.parse(data)
    if (!Array.isArray(parsed)) return undefined
    return parsed.every(
      (thread) =>
        isRecord(thread) &&
        isSessionThreadId(thread.id) &&
        typeof thread.title === "string" &&
        typeof thread.status === "string",
    )
      ? (parsed as readonly SessionThreadSummary[])
      : undefined
  } catch {
    return undefined
  }
}

function endOf(data: string): SessionFollowEnd | undefined {
  const payload = payloadOf(data)
  if (payload === undefined) return undefined
  const { sessionId, outcome, reason, detail } = payload
  if (typeof sessionId !== "string") return undefined
  if (typeof outcome !== "string") return undefined
  if (typeof reason !== "string") return undefined
  if (typeof detail !== "string") return undefined
  return {
    sessionId,
    outcome: outcome as SessionOutcome,
    reason: reason as SessionEndReason,
    detail,
  }
}

export function createSessionFollower(options: SessionFollowerOptions): SessionFollower {
  const log = options.onLog ?? (() => {})

  function refusalOf(
    code: SessionFollowRefusalCode,
    message: string,
  ): { readonly ok: false; readonly refusal: SessionFollowRefusal } {
    log(`session follow refused (${code}): ${message}`)
    return { ok: false, refusal: { code, message } }
  }

  return {
    subscribe(
      onFrame: (frame: SessionFollowFrame) => void,
      threadId?: string,
    ): SessionSubscription {
      // `active` is the whole lifetime: a stopped subscription never delivers another frame, and
      // every path that ends one goes through `stop`, so no two ends can both speak.
      let active = true
      let answered = false
      let request: ClientRequest | undefined
      let response: IncomingMessage | undefined
      let resolveEstablished: (outcome: SessionSubscribeOutcome) => void = () => {}
      const established = new Promise<SessionSubscribeOutcome>((resolve) => {
        resolveEstablished = resolve
      })

      const answer = (outcome: SessionSubscribeOutcome): void => {
        if (answered) return
        answered = true
        resolveEstablished(outcome)
      }

      const deliver = (frame: SessionFollowFrame): void => {
        if (active) onFrame(frame)
      }

      const stop = (): void => {
        if (!active) return
        active = false
        // The stream this launch opened is this subscription's: leaving it means giving it back,
        // not leaving a connection running behind a window nobody is drawing.
        response?.destroy()
        request?.destroy()
        // A stopped subscription still answers, so an ask that was never established cannot hang.
        answer({
          ok: false,
          refusal: {
            code: "stream_failed",
            message: "the subscription was stopped before the stream was established",
          },
        })
      }

      const baseUrl = options.baseUrl()
      if (baseUrl === undefined) {
        answer(
          refusalOf(
            "no_session_running",
            "no session is running: the backend has not started, so there is no stream to follow",
          ),
        )
        return { established, stop }
      }

      const url = new URL(SESSION_EVENTS_PATH, baseUrl)
      if (threadId !== undefined) url.searchParams.set("thread", threadId)
      request = httpRequest(
        url,
        {
          method: "GET",
          // No pooled socket: a follow owns its connection and gives it back when the stream ends,
          // instead of leaving a keep-alive socket running behind a session nobody watches.
          agent: false,
          headers: {
            authorization: `Bearer ${options.token()}`,
            origin: options.origin(),
            accept: "text/event-stream",
          },
        },
        (streamed) => {
          response = streamed
          const status = streamed.statusCode ?? 0

          if (status === 404) {
            streamed.resume()
            answer(
              refusalOf(
                "no_session_running",
                "no session is running: the backend serves no session event stream",
              ),
            )
            stop()
            return
          }
          if (status !== 200) {
            streamed.resume()
            answer(refusalOf("stream_failed", `the session stream answered ${String(status)}`))
            stop()
            return
          }

          // The stream is open: from here the frames are the answer, and each one is delivered as
          // it parses. Nothing waits for the stream to end — a live session does not.
          answer({ ok: true })

          let sequence = 0
          let end: SessionFollowEnd | undefined
          let rest = ""
          let failure: string | undefined

          streamed.setEncoding("utf8")
          streamed.on("data", (chunk: string) => {
            const parsed = parseFrames(rest + chunk)
            rest = parsed.rest
            for (const frame of parsed.frames) {
              if (frame.event === "session.event") {
                const event = eventOf(frame.data)
                if (event === undefined) {
                  failure ??= "the session stream carried a frame this app cannot read"
                  continue
                }
                sequence += 1
                deliver({ type: "event", sequence, event })
                continue
              }
              if (frame.event === "provider.event") {
                const event = providerEventOf(frame.data)
                if (event === undefined) {
                  failure ??= "the session stream carried a frame this app cannot read"
                  continue
                }
                deliver({ type: "provider-event", event })
                continue
              }
              if (frame.event === "provider.snapshot") {
                const state = snapshotOf(frame.data)
                if (state === undefined) {
                  failure ??= "the session stream carried a snapshot this app cannot read"
                  continue
                }
                deliver({ type: "provider-snapshot", state })
                continue
              }
              if (frame.event === "session.threads") {
                const threads = threadsOf(frame.data)
                if (threads === undefined) {
                  failure ??= "the session stream carried a thread list this app cannot read"
                  continue
                }
                deliver({ type: "threads", threads })
                continue
              }
              if (frame.event === "session.end") {
                const ending = endOf(frame.data)
                if (ending === undefined) {
                  failure ??= "the session stream carried a session end this app cannot read"
                  continue
                }
                end = ending
              }
            }
          })

          const finished = (): void => {
            if (!active) return
            if (failure !== undefined) {
              deliver({ type: "refusal", refusal: { code: "stream_failed", message: failure } })
              stop()
              return
            }
            if (end === undefined) {
              deliver({
                type: "refusal",
                refusal: {
                  code: "stream_failed",
                  message: "the stream ended without a session end",
                },
              })
              stop()
              return
            }
            log(`session followed: ${String(sequence)} event(s), ended ${end.outcome}`)
            deliver({ type: "end", end })
            stop()
          }

          streamed.on("end", finished)
          streamed.on("close", finished)
          streamed.on("error", () => {
            if (!active) return
            deliver({
              type: "refusal",
              refusal: {
                code: "stream_failed",
                message: "the session stream failed while it was being read",
              },
            })
            stop()
          })
        },
      )

      request.on("error", (error: unknown) => {
        if (answered) return
        if (!active) {
          answer(refusalOf("stream_failed", "the subscription was stopped before it was made"))
          return
        }
        answer(
          refusalOf(
            "backend_unreachable",
            `the session stream could not be reached: ${messageOf(error)}`,
          ),
        )
        stop()
      })
      request.end()

      return { established, stop }
    },
  }
}
