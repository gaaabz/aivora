import {
  EMPTY_THREAD_ID,
  isSessionThreadId,
  MAIN_THREAD_ID,
  type ProviderEvent,
  type SessionThreadSummary,
} from "@aivora/contracts"
import { useEffect, useMemo, useState } from "react"

import type { SessionUpdateNotification } from "./acp"
import { applySessionUpdate, EMPTY_TIMELINE, endTimeline, type TimelineState } from "./model/reduce"
import type { ChatRow, ProviderRow } from "./model/rows"
import { projectProviderRows } from "./provider-rows"
import {
  applyProviderEvent,
  EMPTY_PROVIDER_STATE,
  type ProviderState,
  replaceWithSnapshot,
} from "./provider-state"

/**
 * ## Frames, not one answer
 *
 * The bridge (`apps/desktop/src/session-follow.ts`) owns the only connection to the backend's event
 * stream, and it pushes: the window subscribes, each `session/update` reaches it as it arrives, and
 * the rows grow one frame at a time. That is why a live session is visible at all — it never ends,
 * so an answer that waited for the end would never come.
 *
 * Each frame is **folded into what the view already holds** (`withFrame` → `applySessionUpdate`,
 * the reducer's own step) instead of re-reducing the whole list: one update costs one pass over
 * the rows it touches, and the fold over the same frames is by construction the same rows a single
 * `reduceTimeline` of them all derives. A test pins that equality, frame by frame, against the
 * one-shot reduce.
 *
 * ## Mirrored, not shared
 *
 * The subscription's shapes below mirror `apps/desktop/src/session-follow.ts` (which in turn
 * mirrors the backend's `/session/events`) and `packages/contracts`' `SessionOutcome`/
 * `SessionEndReason`. `packages/contracts` is another writer's surface in this milestone and
 * `window.d.ts` declares only `AivoraBridge`, so the session bridge is read structurally instead:
 * `readSessionBridge` accepts exactly one object with one `follow` function and one `stop`.
 */

/** Why a follow could not happen: the closed set `apps/desktop/src/session-follow.ts` answers. */
export type SessionFollowRefusalCode =
  | "no_session_running"
  | "backend_unreachable"
  | "stream_failed"

export interface SessionFollowRefusal {
  readonly code: SessionFollowRefusalCode
  readonly message: string
}

/** §7's `SessionOutcome`, mirrored. */
export type SessionOutcome = "completed" | "cancelled" | "killed" | "failed"

/** The `SessionEndReason` values `apps/backend/src/agent-session.ts` can report, mirrored. */
export type SessionEndReason =
  | "turn_completed"
  | "closed"
  | "client_cancel"
  | "peer_cancelled"
  | "kill_switch"
  | "budget_exceeded"
  | "peer_closed"
  | "peer_error"
  | "peer_timeout"
  | "protocol_error"
  | "agent_error"
  | "turn_stopped"

/** The terminal frame: how the session ended, in `session.end`'s own vocabulary. */
export interface SessionEnd {
  readonly sessionId: string
  readonly outcome: SessionOutcome
  readonly reason: SessionEndReason
  readonly detail: string
}

/**
 * One notification as the stream carries it: ACP's JSON-RPC 2.0 envelope with an open `method` and
 * `params` (`AcpNotification` in `packages/contracts`, mirrored). The envelope is open on purpose —
 * a stream carries more than `session/update` — so `toSessionUpdate` is what narrows it.
 */
export interface LiveNotification {
  readonly jsonrpc: "2.0"
  readonly method: string
  readonly params?: unknown
}

/**
 * One frame the bridge hands the view: an update as it arrives — numbered by delivery, so order,
 * duplicates and gaps are checkable — then how the stream ended.
 */
export type SessionFrame =
  | { readonly type: "event"; readonly sequence: number; readonly event: LiveNotification }
  | { readonly type: "provider-event"; readonly event: ProviderEvent }
  | { readonly type: "provider-snapshot"; readonly state: ProviderState }
  | { readonly type: "threads"; readonly threads: readonly SessionThreadSummary[] }
  | { readonly type: "end"; readonly end: SessionEnd }
  | { readonly type: "refusal"; readonly refusal: SessionFollowRefusal }

/** What the bridge answers when the window subscribes: the stream is open, or why it is not. */
export type SessionSubscribeOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly refusal: SessionFollowRefusal }

/** The window's one way to follow a session: a subscription, and the unsubscribe that ends it. */
export interface SessionBridge {
  follow(
    onFrame: (frame: SessionFrame) => void,
    threadId?: string,
  ): Promise<SessionSubscribeOutcome>
  stop(): Promise<void>
}

/**
 * What the view got when it asked: the bridge's own answer, or — when the window has no desktop
 * bridge at all (a browser tab outside Electron) — a reason of its own. `bridgeMissing` is not one
 * of main's refusal codes, because main was never asked.
 */
export type ChatAnswer =
  | SessionSubscribeOutcome
  | { readonly ok: false; readonly bridgeMissing: true; readonly message: string }

/** Which source the rows come from, and what the view says about it. */
export interface ChatSource {
  readonly kind: "none" | "live"
  readonly rows: readonly ChatRow[]
  readonly note: string | null
  /** How the session ended, when the rows came from a session. */
  readonly end: SessionEnd | null
}

export interface ChatSessionState {
  /** The rows this view draws, chosen by `sourceOf`. */
  readonly source: ChatSource
  /** True until the bridge has answered the subscribe, so the line can say it is still looking. */
  readonly asking: boolean
  readonly provider: ProviderState
  readonly threads?: readonly SessionThreadSummary[] | undefined
}

/**
 * What the view holds while it listens: the frames folded so far, in the order they arrived.
 *
 * `events` is how many event frames arrived — zero with no refusal means a livestream that has not
 * spoken yet, which is a different thing from no session at all.
 */
export interface LiveListening {
  readonly timeline: TimelineState
  readonly provider: ProviderState
  /** True once the bridge said the stream is open: from then on the rows are the stream's. */
  readonly subscribed: boolean
  readonly events: number
  readonly end: SessionEnd | null
  readonly refusal: SessionFollowRefusal | null
  readonly asking: boolean
  readonly bridgeMissing: string | null
  readonly threads?: readonly SessionThreadSummary[] | undefined
}

export const LISTENING: LiveListening = {
  timeline: EMPTY_TIMELINE,
  provider: EMPTY_PROVIDER_STATE,
  subscribed: false,
  events: 0,
  end: null,
  refusal: null,
  asking: true,
  bridgeMissing: null,
}

export function liveThreadId(activeConversationId: string | null): string {
  if (activeConversationId === null) return EMPTY_THREAD_ID
  return isSessionThreadId(activeConversationId) ? activeConversationId : MAIN_THREAD_ID
}

export function forNextThread(state: LiveListening): LiveListening {
  return state.subscribed
    ? { ...LISTENING, subscribed: true, asking: false, threads: state.threads }
    : LISTENING
}

const NO_SESSION: ChatSource = { kind: "none", rows: [], note: null, end: null }

const REFUSAL_NOTES: Readonly<Record<SessionFollowRefusalCode, string | null>> = {
  no_session_running: null,
  backend_unreachable:
    "No se pudo conectar con el servicio de Aivora. Cierra la aplicación y vuelve a abrirla.",
  stream_failed: "No se pudieron cargar tus chats. Cierra la aplicación y vuelve a abrirla.",
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One notification, narrowed to the `session/update` envelope the reducer reads.
 *
 * Everything else a stream carries — a permission request, a frame with no params, an update that
 * is not an object — is `undefined`: the reducer's own rule is that an update it does not know is
 * ignored, so nothing here interprets it twice.
 */
export function toSessionUpdate(
  notification: LiveNotification,
): SessionUpdateNotification | undefined {
  if (notification.method !== "session/update") return undefined
  const { params } = notification
  if (!isRecord(params)) return undefined
  const { update } = params
  if (!isRecord(update)) return undefined
  if (typeof update.sessionUpdate !== "string") return undefined
  return notification as unknown as SessionUpdateNotification
}

/**
 * One frame, folded into what the view holds.
 *
 * An event frame applies exactly one `session/update` — the reducer's own step — so the state after
 * N frames is the state a single `reduceTimeline` of those N updates derives. An update the reducer
 * does not know is still an event frame: it counts (the stream spoke) and changes no row. The end
 * frame closes the timeline, because a stream that ends without a trailing `idle` transition would
 * leave its last answer streaming forever, and the session's end is exactly the fact that nothing
 * is streaming any more.
 *
 * Every frame answers with a new object, which is what makes React re-render on each append.
 */
export function withFrame(state: LiveListening, frame: SessionFrame): LiveListening {
  switch (frame.type) {
    case "event": {
      const update = toSessionUpdate(frame.event)
      return {
        ...state,
        timeline:
          update === undefined ? state.timeline : applySessionUpdate(state.timeline, update),
        subscribed: true,
        events: state.events + 1,
        refusal: null,
        asking: false,
      }
    }
    case "provider-event":
      return {
        ...state,
        provider: applyProviderEvent(state.provider, frame.event),
        subscribed: true,
        events: state.events + 1,
        refusal: null,
        asking: false,
      }
    case "provider-snapshot":
      return {
        ...state,
        provider: replaceWithSnapshot(state.provider, frame.state),
        subscribed: true,
        refusal: null,
        asking: false,
      }
    case "threads":
      return { ...state, threads: frame.threads, subscribed: true, refusal: null, asking: false }
    case "end":
      return { ...state, subscribed: true, end: frame.end, refusal: null, asking: false }
    // A refusal frame is news from an open stream: it was subscribed, and it stays drawn.
    case "refusal":
      return { ...state, subscribed: true, refusal: frame.refusal, asking: false }
  }
}

/**
 * The bridge's answer to the subscribe.
 *
 * A refusal that arrives after a frame is not news: the stream spoke, so the subscription
 * happened, and the rows it already delivered stay on screen.
 */
export function withAnswer(state: LiveListening, answer: ChatAnswer): LiveListening {
  if (answer.ok) return { ...state, subscribed: true, asking: false, bridgeMissing: null }
  if ("bridgeMissing" in answer) {
    return { ...state, asking: false, bridgeMissing: answer.message }
  }
  if (state.events > 0) return { ...state, asking: false }
  return { ...state, asking: false, refusal: answer.refusal }
}

/** The rows a session's frames have produced so far, ended only once the session ended. */
export function liveRows(state: LiveListening): readonly ChatRow[] {
  return state.end === null ? state.timeline.rows : endTimeline(state.timeline).rows
}

export function providerRowsOf(state: LiveListening): readonly ProviderRow[] {
  return projectProviderRows(state.provider)
}

/** The one place the view's source is chosen. Pure: what the view holds in, the rows to draw out. */
export function sourceOf(state: LiveListening): ChatSource {
  const note = state.refusal === null ? null : REFUSAL_NOTES[state.refusal.code]
  if (state.subscribed || state.events > 0 || state.end !== null) {
    return { kind: "live", rows: liveRows(state), note, end: state.end }
  }
  return { ...NO_SESSION, note: state.bridgeMissing ?? note }
}

/**
 * Asks the bridge for the session, once, handing every frame it pushes to `onFrame`.
 *
 * `bridge === undefined` is the window without the desktop bridge. A follow that throws (an IPC
 * channel closed between the ask and the answer) becomes a `stream_failed` refusal instead of an
 * unhandled rejection, so one failed ask can never leave the view waiting.
 */
export async function attachSession(
  bridge: SessionBridge | undefined,
  onFrame: (frame: SessionFrame) => void,
  threadId?: string,
): Promise<ChatAnswer> {
  if (bridge === undefined) {
    return {
      ok: false,
      bridgeMissing: true,
      message: "Esta ventana no tiene el puente de escritorio: aquí no se pueden ver tus chats.",
    }
  }
  try {
    return await (threadId === undefined
      ? bridge.follow(onFrame)
      : bridge.follow(onFrame, threadId))
  } catch (error) {
    return {
      ok: false,
      refusal: {
        code: "stream_failed",
        message: `the window could not follow the session: ${messageOf(error)}`,
      },
    }
  }
}

/**
 * The session bridge, read structurally: the one object with one `follow` function and one `stop`
 * under `session`. Anything else — no bridge, no `session`, a `follow` that is not a function — is
 * the window that cannot follow a session.
 */
export function readSessionBridge(candidate: unknown): SessionBridge | undefined {
  if (!isRecord(candidate)) return undefined
  const { session } = candidate
  if (!isRecord(session)) return undefined
  if (typeof session.follow !== "function") return undefined
  if (typeof session.stop !== "function") return undefined
  // The two methods, and nothing beside them: the window gets a closed list of requests, not the
  // object it happened to be handed.
  const follow = session.follow as (
    onFrame: (frame: SessionFrame) => void,
    threadId?: string,
  ) => Promise<SessionSubscribeOutcome>
  const stop = session.stop as () => Promise<void>
  return {
    follow: (onFrame, threadId) =>
      threadId === undefined
        ? follow.call(session, onFrame)
        : follow.call(session, onFrame, threadId),
    stop: () => stop.call(session),
  }
}

/**
 * Wires a bridge to the view's state: one commit per frame as it is pushed, one for the answer,
 * and the unsubscribe it returns.
 *
 * This is the whole subscription, in one place that needs no DOM to prove: `commit` is React's own
 * state setter in the view and a plain recorder in a test, so every frame is exactly one commit and
 * a frame that arrives after the release is dropped.
 */
export function listenToSession(
  bridge: SessionBridge | undefined,
  commit: (update: (state: LiveListening) => LiveListening) => void,
  threadId?: string,
): () => void {
  let stopped = false

  // `attachSession` answers when the subscribe did; the frames it pushed before then are already
  // folded.
  void attachSession(
    bridge,
    (frame) => {
      if (stopped) return
      commit((previous) => withFrame(previous, frame))
    },
    threadId,
  ).then((answer) => {
    if (stopped) return
    commit((previous) => withAnswer(previous, answer))
  })

  return () => {
    stopped = true
    void bridge?.stop().catch(() => undefined)
  }
}

/**
 * The view's session: one subscription for as long as the view is mounted, its frames folded as
 * they arrive, and the unsubscribe when the view goes away.
 *
 * There is no re-ask. A turn is not a new subscription — the stream keeps running across the turn
 * boundary and its frames keep landing in the same timeline — so a second prompt never replays the
 * recording it already drew. That is what makes two prompts in a row continue in one view.
 */
export function useChatSession(threadId: string): ChatSessionState {
  const [held, setHeld] = useState({ threadId, listening: LISTENING })
  const listening = useMemo(
    () => (held.threadId === threadId ? held.listening : forNextThread(held.listening)),
    [held, threadId],
  )

  useEffect(
    () =>
      listenToSession(
        readSessionBridge(window.aivora),
        (update) =>
          setHeld((previous) => ({
            threadId,
            listening: update(
              previous.threadId === threadId
                ? previous.listening
                : forNextThread(previous.listening),
            ),
          })),
        threadId,
      ),
    [threadId],
  )

  const source = useMemo(() => sourceOf(listening), [listening])
  return {
    source,
    asking: listening.asking,
    provider: listening.provider,
    threads: listening.threads,
  }
}
