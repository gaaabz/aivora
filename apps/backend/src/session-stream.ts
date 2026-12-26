import type { AcpNotification, SessionEnd } from "@aivora/contracts"

/**
 * A live session's event stream as the loopback channel serves it (M4).
 *
 * The harness already records every notification a session's peer sends, verbatim and in order,
 * and already answers how the session ended. This file is only the wire format: it turns that
 * recording into server-sent events, so a window can follow a session it does not own a socket to.
 *
 * ## Why the stream is served from a subscription, not a snapshot
 *
 * `follow` delivers the events a session has already recorded **synchronously**, from the moment it
 * is called, and then each new one. A route that read `events()` and then subscribed would lose
 * anything that arrived between the two; here there is no gap to lose, and the sequence a client
 * reads is the session's own order.
 *
 * ## The frames
 *
 * One `session.event` frame per recorded notification, `id` counting from 1 in arrival order, then
 * exactly one `session.end` frame carrying the outcome — and then the response ends. A stream that
 * is followed after the session is over therefore replays the whole recording and closes, which is
 * the same bytes a live follower ends with.
 */

/** The route this stream is served on; like every other route, the caller cannot choose it. */
export const SESSION_EVENTS_PATH = "/session/events"

/**
 * What the route needs of a session. `AgentSession` satisfies it as it is: the stream is read from
 * a session's public surface, never from its internals.
 */
export interface SessionEventSource {
  /** The session id the agent named, echoed in the end frame. */
  readonly id: string
  /**
   * Delivers what the session has already recorded, in order, and then every new event. Returns
   * the unsubscribe; a follower that leaves must call it so a dead response is not written to.
   */
  follow(listener: (event: AcpNotification) => void): () => void
  /** Resolves with the session's one end, whenever and however it happens. */
  whenEnded(): Promise<SessionEnd>
}

/** Where the frames go: the HTTP response, or a test's own recorder. */
export interface SessionStreamSink {
  write(chunk: string): void
  end(): void
}

function frame(fields: Readonly<Record<string, string>>): string {
  const lines: string[] = []
  for (const [name, value] of Object.entries(fields)) lines.push(`${name}: ${value}`)
  return `${lines.join("\n")}\n\n`
}

/** One recorded notification, as its frame. `id` is its position in the session's stream. */
export function sessionEventFrame(sequence: number, event: AcpNotification): string {
  return frame({ id: String(sequence), event: "session.event", data: JSON.stringify(event) })
}

/** The terminal frame: how the session ended, named with the same vocabulary as `session.end`. */
export function sessionEndFrame(sequence: number, sessionId: string, end: SessionEnd): string {
  return frame({
    id: String(sequence),
    event: "session.end",
    data: JSON.stringify({
      sessionId,
      outcome: end.outcome,
      reason: end.reason,
      detail: end.detail,
    }),
  })
}

/**
 * Serves one follower until the session ends. Returns the release: it stops the subscription, and
 * a released stream writes nothing more (a client that disconnected ended the conversation).
 */
export function openSessionStream(source: SessionEventSource, sink: SessionStreamSink): () => void {
  let sequence = 0
  let active = true
  let stop: (() => void) | undefined

  /** Unsubscribed exactly once, whether the session ended or the client left first. */
  const unsubscribe = (): void => {
    const listening = stop
    stop = undefined
    listening?.()
  }

  const write = (chunk: string): void => {
    if (active) sink.write(chunk)
  }

  stop = source.follow((event) => {
    sequence += 1
    write(sessionEventFrame(sequence, event))
  })

  void source.whenEnded().then((end) => {
    if (!active) return
    sequence += 1
    write(sessionEndFrame(sequence, source.id, end))
    active = false
    unsubscribe()
    sink.end()
  })

  return () => {
    active = false
    unsubscribe()
  }
}
