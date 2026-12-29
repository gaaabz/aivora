import { type ClientRequest, request as httpRequest, type IncomingMessage } from "node:http"
import {
  createFrameReader,
  SESSION_EVENTS_PATH,
  type SessionFollowFrame,
  type SessionFollowRefusal,
  type SessionFollowRefusalCode,
} from "./session-frames.ts"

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

export type {
  ProviderSnapshotState,
  SessionFollowEnd,
  SessionFollowFrame,
  SessionFollowRefusal,
  SessionFollowRefusalCode,
} from "./session-frames.ts"
export { SESSION_EVENTS_PATH } from "./session-frames.ts"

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

          const reader = createFrameReader(deliver)

          streamed.setEncoding("utf8")
          streamed.on("data", (chunk: string) => {
            reader.read(chunk)
          })

          const finished = (): void => {
            if (!active) return
            const { end, failure, sequence } = reader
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
