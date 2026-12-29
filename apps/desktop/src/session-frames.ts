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

export const SESSION_EVENTS_PATH = "/session/events"

export interface SessionFollowEnd {
  readonly sessionId: string
  readonly outcome: SessionOutcome
  readonly reason: SessionEndReason
  readonly detail: string
}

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

export type SessionFollowFrame =
  | { readonly type: "event"; readonly sequence: number; readonly event: AcpNotification }
  | { readonly type: "provider-event"; readonly event: ProviderEvent }
  | { readonly type: "provider-snapshot"; readonly state: ProviderSnapshotState }
  | { readonly type: "threads"; readonly threads: readonly SessionThreadSummary[] }
  | { readonly type: "end"; readonly end: SessionFollowEnd }
  | { readonly type: "refusal"; readonly refusal: SessionFollowRefusal }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

interface Frame {
  readonly event?: string
  readonly data: string
}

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

export interface FrameReader {
  read(chunk: string): void
  readonly sequence: number
  readonly failure: string | undefined
  readonly end: SessionFollowEnd | undefined
}

export function createFrameReader(deliver: (frame: SessionFollowFrame) => void): FrameReader {
  let sequence = 0
  let end: SessionFollowEnd | undefined
  let rest = ""
  let failure: string | undefined

  return {
    read(chunk) {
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
    },
    get sequence() {
      return sequence
    },
    get failure() {
      return failure
    },
    get end() {
      return end
    },
  }
}
