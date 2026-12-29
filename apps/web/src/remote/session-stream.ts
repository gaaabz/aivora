import type { SessionSubscribeOutcome } from "../../../desktop/src/session-follow.ts"
import {
  createFrameReader,
  SESSION_EVENTS_PATH,
  type SessionFollowFrame,
} from "../../../desktop/src/session-frames.ts"

export type OnWake = (wake: (networkChanged: boolean) => void) => () => void

export interface SessionStreamOptions {
  readonly origin: string
  readonly key: string
  readonly request: typeof fetch
  readonly onWake: OnWake
  readonly retryMs: readonly number[]
  readonly silenceMs: number
  readonly onTrouble: () => void
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done)
    if (signal.aborted) done()
  })
}

export function followSession(
  options: SessionStreamOptions,
  deliver: (frame: SessionFollowFrame) => void,
  signal: AbortSignal,
  threadId?: string,
): Promise<SessionSubscribeOutcome> {
  const { origin, key, request, onWake, retryMs, silenceMs, onTrouble } = options
  const url = new URL(SESSION_EVENTS_PATH, origin)
  if (threadId !== undefined) url.searchParams.set("thread", threadId)
  let cursor: number | undefined
  let failures = 0

  const connect = async (
    connection: AbortController,
    heard: () => void,
    open: () => void,
  ): Promise<SessionSubscribeOutcome | undefined> => {
    const response = await request(url, {
      headers: {
        authorization: `Bearer ${key}`,
        accept: "text/event-stream",
        ...(cursor === undefined ? {} : { "last-event-id": String(cursor) }),
      },
      cache: "no-store",
      signal: connection.signal,
    })
    if (response.status === 401 || response.status === 404) {
      const code = response.status === 404 ? "no_session_running" : "stream_failed"
      const message = `the session stream answered ${response.status}`
      return { ok: false, refusal: { code, message } }
    }
    if (!response.ok || response.body === null) return undefined
    open()
    const frames = createFrameReader((frame) => {
      if (signal.aborted) return
      if (frame.type === "provider-event") cursor = frame.event.seq
      else if (frame.type === "provider-snapshot") cursor = frame.state.lastSeq
      deliver(frame)
    })
    const text = response.body.pipeThrough(new TextDecoderStream()).getReader()
    for (;;) {
      const { done, value } = await text.read()
      if (done) return undefined
      heard()
      frames.read(value)
      if (frames.end !== undefined) {
        deliver({ type: "end", end: frames.end })
        return { ok: true }
      }
      if (frames.failure !== undefined) {
        const refusal = { code: "stream_failed", message: frames.failure } as const
        deliver({ type: "refusal", refusal })
        return { ok: false, refusal }
      }
    }
  }

  return new Promise((resolve) => {
    const run = async (): Promise<void> => {
      while (!signal.aborted) {
        const connection = new AbortController()
        const waiting = new AbortController()
        const cut = (): void => {
          connection.abort()
          waiting.abort()
        }
        let heardAt = Date.now()
        let watchdog = setTimeout(cut, silenceMs)
        const heard = (): void => {
          failures = 0
          heardAt = Date.now()
          clearTimeout(watchdog)
          watchdog = setTimeout(cut, silenceMs)
        }
        const sleep = onWake((networkChanged) => {
          waiting.abort()
          if (networkChanged || Date.now() - heardAt > silenceMs / 2) connection.abort()
        })
        signal.addEventListener("abort", cut)
        const outcome = await connect(connection, heard, () => resolve({ ok: true })).catch(
          () => undefined,
        )
        clearTimeout(watchdog)
        connection.abort()
        if (outcome === undefined) {
          if (!signal.aborted) onTrouble()
          const delay = retryMs[Math.min(failures, retryMs.length - 1)] ?? 0
          failures += 1
          await pause(delay, waiting.signal)
        }
        sleep()
        signal.removeEventListener("abort", cut)
        if (outcome !== undefined) {
          resolve(outcome)
          return
        }
      }
      resolve({ ok: false, refusal: { code: "stream_failed", message: "the follow was stopped" } })
    }
    void run()
  })
}
