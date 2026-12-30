import {
  type BackendMessage,
  type BrowserAgentPage,
  type BrowserAgentResult,
  type BrowserCallMessage,
  type BrowserChannelEvent,
  type BrowserOperation,
  type BrowserOperationRefusal,
  type BrowserOperationResult,
  type BrowserOutcome,
  type BrowserPageDialog,
  type BrowserRefusalReason,
  type BrowserSnapshotNode,
  parseMetaAddress,
} from "@aivora/contracts"
import type { AuditLog } from "./audit-log.ts"

/**
 * The backend's end of the browser channel (S5 c / T12).
 *
 * The surface is Electron's, so it lives in main; the harness lives here. `docs/HARNESS-CONTRACT.md`
 * has no second transport in it, so the browser operations travel over the fork IPC channel
 * that already carries the startup handshake (`BackendMessage` one way, `MainMessage` back), and
 * this file is the whole of the backend's side of it: one request per operation, correlated by an
 * id main was never asked to invent, and one audit record per navigation or refusal the surface
 * reports.
 *
 * ## The deadline is the point
 *
 * A missing browser, a dead channel and a main that stopped answering are three different faults
 * with one required behaviour: a legible refusal instead of a hang. So every call is bounded here,
 * on the side that would otherwise wait forever:
 *
 *  - nothing is open and the channel is closed → `browser_unavailable`, immediately, before a
 *    message is sent;
 *  - the write itself fails — a closed pipe, a dying parent, or a write `send` accepted and the
 *    pipe then rejected before flushing → `browser_unavailable`, immediately, on the failure
 *    rather than at the deadline, and traced so the fault is visible;
 *  - main never answers → `timeout` when the deadline expires, and the pending entry is dropped so
 *    a late answer cannot be mistaken for the next call's;
 *  - an answer that cannot be read → `browser_unavailable`, naming what was unreadable.
 *
 * This deadline bounds the round trip. Main bounds the operation itself against a page that is
 * live but busy (`browser-service.ts`); neither bound substitutes for the other.
 */

/** What the real transport is: `process.send` and `process.on("message")` in production. */
export interface BrowserChannelPort {
  /** True while the channel to main is usable. A closed channel is a refusal, not a wait. */
  readonly connected: boolean
  /**
   * Writes one message to main. Throwing is how a closed pipe reports itself, and so is
   * `onWriteFailed`, which is how a pipe that dies between the write and its flush reports itself
   * — the failure `process.send`'s callback carries (R4-async-send-error-swallowed). A port that
   * cannot report failures asynchronously is not this interface's business: it never calls it.
   */
  send(message: BackendMessage, onWriteFailed?: (error: unknown) => void): void
  /** Registers the listener main's messages arrive on; returns the unsubscribe. */
  onMessage(listener: (message: unknown) => void): () => void
}

export interface BrowserChannelOptions {
  readonly port: BrowserChannelPort
  /** §7's append-only log. Navigations and refusals are audited here, never in main. */
  readonly audit: AuditLog
  /** How long one round trip may take before the call is refused as a `timeout`. */
  readonly deadlineMs?: number
  /** Where an unreadable message is reported. Never thrown: this process must keep serving. */
  readonly onLog?: (line: string) => void
}

export interface BrowserChannel {
  /** The bound every call is held to, for a caller that reports it. */
  readonly deadlineMs: number
  /**
   * Diagnostic (R4-pendingoperation-leak): how many calls this channel still holds any state for.
   *
   * Nothing in the product branches on it — the leak it exposes is invisible from outside, because
   * a retained entry for an answered call changes no answer and no audit record. It is here so a
   * test can observe that a delivered call leaves nothing behind instead of trusting that it does.
   */
  readonly retainedCalls: number
  /** One operation, bounded. Never rejects and never hangs: every answer is a `BrowserOutcome`. */
  call(operation: BrowserOperation, args: unknown, clientId?: string): Promise<BrowserOutcome>
  /** Refuses every call in flight as unavailable and stops listening. Idempotent. */
  close(): void
}

/** Ten seconds: a page load, a click and a read are all local work, never a model's turn. */
const DEFAULT_DEADLINE_MS = 10_000

const REFUSAL_REASONS: readonly BrowserRefusalReason[] = [
  "origin_not_allowed",
  "invalid_url",
  "load_failed",
  "download_not_granted",
  "permission_not_granted",
]

interface Pending {
  readonly settle: (outcome: BrowserOutcome) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function unavailable(operation: BrowserOperation, message: string): BrowserOutcome {
  return {
    ok: false,
    refusal: { code: "browser_unavailable", operation, message },
  }
}

function channelEventOf(value: unknown): BrowserChannelEvent | undefined {
  if (!isRecord(value)) return undefined
  const profile = value.profile
  if (typeof profile !== "string" || profile.length === 0) return undefined

  if (value.kind === "closed") return { kind: "closed", profile }

  if (value.kind === "navigated") {
    const url = value.url
    if (typeof url !== "string" || url.length === 0) return undefined
    return { kind: "navigated", profile, url }
  }

  if (value.kind === "refused") {
    const url = value.url
    const reason = value.reason
    const message = value.message
    const origin = value.origin
    if (typeof url !== "string" || typeof message !== "string") return undefined
    if (typeof reason !== "string" || !REFUSAL_REASONS.includes(reason as BrowserRefusalReason)) {
      return undefined
    }
    return {
      kind: "refused",
      profile,
      url,
      reason: reason as BrowserRefusalReason,
      message,
      ...(typeof origin === "string" && origin.length > 0 ? { origin } : {}),
    }
  }

  return undefined
}

function snapshotNodeOf(value: unknown): BrowserSnapshotNode | undefined {
  if (!isRecord(value) || typeof value.role !== "string" || typeof value.name !== "string") {
    return undefined
  }
  const { role, name, ref, url, states, dialog, blocked } = value
  if (ref !== undefined && !Number.isSafeInteger(ref)) return undefined
  if (states !== undefined && !(Array.isArray(states) && states.every(isString))) return undefined
  return {
    role,
    name,
    ...(ref === undefined ? {} : { ref: ref as number }),
    ...(typeof value.value === "string" ? { value: value.value } : {}),
    ...(typeof url === "string" ? { url } : {}),
    ...(states === undefined ? {} : { states }),
    ...(typeof dialog === "number" ? { dialog } : {}),
    ...(blocked === true ? { blocked } : {}),
  }
}

const DIALOG_TYPES: readonly BrowserPageDialog["type"][] = [
  "alert",
  "confirm",
  "prompt",
  "beforeunload",
]

function pageDialogsOf(value: unknown): readonly BrowserPageDialog[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const type = DIALOG_TYPES.find((known) => isRecord(entry) && known === entry.type)
    return type === undefined ? [] : [{ type, message: String(entry.message) }]
  })
}

const AGENT_PAGES: readonly BrowserAgentPage[] = [
  "none",
  "sign_in",
  "captcha",
  "limited",
  "not_readable",
  "ready",
]

function agentResultOf(value: Record<string, unknown>): BrowserAgentResult | undefined {
  const { url, visible, allowed, page, look, clicked, posts } = value
  const known = AGENT_PAGES.find((candidate) => candidate === page)
  if (known === undefined || typeof visible !== "boolean" || typeof allowed !== "boolean") {
    return undefined
  }
  const extra = known === "ready" ? { look, posts } : {}
  return {
    operation: "agent",
    url: String(url),
    visible,
    allowed,
    page: known,
    ...Object.fromEntries(
      Object.entries({ ...extra, clicked }).filter(([, field]) => isRecord(field)),
    ),
  }
}

/** The result main answered with, when it is the operation's own result and nothing else. */
function resultOf(operation: BrowserOperation, value: unknown): BrowserOperationResult | undefined {
  if (!isRecord(value) || value.operation !== operation) return undefined
  const url = value.url
  if (typeof url !== "string") return undefined
  if (operation === "agent") return agentResultOf(value)
  if (operation === "read_text") {
    return typeof value.text === "string" && typeof value.truncated === "boolean"
      ? { operation, url, text: value.text, truncated: value.truncated }
      : undefined
  }
  if (operation === "snapshot") {
    if (!Array.isArray(value.nodes) || typeof value.truncated !== "boolean") return undefined
    const nodes = value.nodes.map(snapshotNodeOf).filter((node) => node !== undefined)
    if (nodes.length !== value.nodes.length) return undefined
    const answered = pageDialogsOf(value.answered)
    const metaAddress = parseMetaAddress(value.metaAddress)
    return {
      operation,
      url,
      nodes,
      truncated: value.truncated,
      ...(answered.length === 0 ? {} : { answered }),
      ...(metaAddress === undefined ? {} : { metaAddress }),
    }
  }
  if (operation === "picture") {
    const { captureId, image, width, height } = value
    return typeof captureId === "number" &&
      typeof image === "string" &&
      typeof width === "number" &&
      typeof height === "number"
      ? { operation, url, captureId, image, width, height }
      : undefined
  }
  if (operation === "point") {
    const { ref, x, y, labels } = value
    return typeof ref === "number" &&
      typeof x === "number" &&
      typeof y === "number" &&
      Array.isArray(labels) &&
      labels.every(isString)
      ? { operation, url, ref, x, y, labels }
      : undefined
  }
  return { operation, url }
}

function refusalOf(
  operation: BrowserOperation,
  value: unknown,
): BrowserOperationRefusal | undefined {
  if (!isRecord(value)) return undefined
  const message = value.message
  if (typeof message !== "string") return undefined
  if (typeof value.code !== "string") return undefined
  const code = value.code as BrowserOperationRefusal["code"]
  const optional: { url?: string; origin?: string; selector?: string } = {}
  for (const field of ["url", "origin", "selector"] as const) {
    const entry = value[field]
    if (typeof entry === "string") optional[field] = entry
  }
  return { code, operation, message, ...optional }
}

/**
 * The channel, over whatever port it is handed.
 *
 * Nothing here decides whether a call is permitted — that is `permission-gate.ts`, before this
 * file is reached — and nothing here decides what the browser may load — that is main's policy.
 * This file carries the call, bounds it, and writes what the surface reported into §7's log.
 */
export function createBrowserChannel(options: BrowserChannelOptions): BrowserChannel {
  const { port, audit } = options
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS
  const log = options.onLog ?? (() => {})
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new TypeError(
      "browser channel deadlineMs: must be a positive, finite number of milliseconds",
    )
  }

  const pending = new Map<string, Pending>()
  let closed = false
  let issued = 0

  function settle(id: string, outcome: BrowserOutcome): void {
    const entry = pending.get(id)
    if (entry === undefined) return
    pending.delete(id)
    // Both halves of a call's state go together (R4-pendingoperation-leak): an answered call that
    // leaves its operation behind leaks one entry per call for the life of this process.
    pendingOperation.delete(id)
    clearTimeout(entry.timer)
    entry.settle(outcome)
  }

  /** §7: what the surface reported, in the one log that is the harness's proof (§7). */
  function record(event: BrowserChannelEvent): void {
    if (event.kind === "navigated") {
      audit.append({ event: "webview.navigate", profile: event.profile, url: event.url })
      return
    }
    if (event.kind === "refused") {
      audit.append({
        event: "webview.refused",
        profile: event.profile,
        url: event.url,
        reason: event.reason,
        ...(event.origin === undefined ? {} : { origin: event.origin }),
      })
      return
    }
    // `closed` is a teardown, not a navigation: §7 has no record for it and this file invents none.
  }

  function onMessage(message: unknown): void {
    if (!isRecord(message)) {
      log("browser channel: an unreadable message arrived from main and was dropped")
      return
    }
    if (message.type === "browser.event") {
      const event = channelEventOf(message.event)
      if (event === undefined) {
        log("browser channel: an unreadable browser event arrived from main and was dropped")
        return
      }
      record(event)
      return
    }
    if (message.type !== "browser.result") return

    const id = message.id
    if (typeof id !== "string" || !pending.has(id)) {
      // A late answer to a call the deadline already refused. It is not this call's answer, and
      // treating it as one would hand a caller a result for work it was told had failed.
      log(`browser channel: an answer for ${typeof id === "string" ? id : "no id"} matched no call`)
      return
    }

    const operation = pendingOperation.get(id)
    if (operation === undefined) {
      settle(id, unavailable("navigate", `the answer to ${id} could not be matched to its call`))
      return
    }

    if (message.ok === true) {
      const result = resultOf(operation, message.result)
      if (result === undefined) {
        settle(id, unavailable(operation, `the answer to ${id} carried no ${operation} result`))
        return
      }
      settle(id, { ok: true, result })
      return
    }

    if (message.ok === false) {
      const refusal = refusalOf(operation, message.refusal)
      if (refusal === undefined) {
        settle(id, unavailable(operation, `the refusal to ${id} could not be read`))
        return
      }
      settle(id, { ok: false, refusal })
      return
    }

    settle(id, unavailable(operation, `the answer to ${id} was neither a result nor a refusal`))
  }

  // The operation each id was issued for: an answer is only accepted for its own operation. It is
  // cleared by the same `settle` that answers the call, and by `close`, so it never outlives one.
  const pendingOperation = new Map<string, BrowserOperation>()

  const unsubscribe = port.onMessage((message) => {
    // A malformed record is a defect in this app's own main, not hostile input, but it must not
    // take down the process that has to keep serving: it is reported and dropped.
    try {
      onMessage(message)
    } catch (error) {
      log(`browser channel: dropped a message that could not be recorded (${messageOf(error)})`)
    }
  })

  function close(): void {
    if (closed) return
    closed = true
    unsubscribe()
    for (const [id, entry] of [...pending]) {
      // Read the operation before dropping the entry: the refusal still has to name what was cut.
      const operation = pendingOperation.get(id) ?? "navigate"
      pending.delete(id)
      pendingOperation.delete(id)
      clearTimeout(entry.timer)
      entry.settle(unavailable(operation, "the browser channel closed before the answer arrived"))
    }
  }

  return {
    deadlineMs,

    get retainedCalls() {
      return pendingOperation.size
    },

    call(operation: BrowserOperation, args: unknown, clientId?: string): Promise<BrowserOutcome> {
      if (closed) return Promise.resolve(unavailable(operation, "the browser channel is closed"))
      if (!port.connected) {
        return Promise.resolve(unavailable(operation, "main is not connected to this backend"))
      }

      issued += 1
      const id = `browser-call-${String(issued)}`
      const message: BrowserCallMessage = {
        type: "browser.call",
        id,
        operation,
        arguments: args,
        ...(clientId === undefined ? {} : { clientId }),
      }

      return new Promise<BrowserOutcome>((settleCall) => {
        const timer = setTimeout(() => {
          settle(id, {
            ok: false,
            refusal: {
              code: "timeout",
              operation,
              message: `the browser did not answer ${operation} within ${String(deadlineMs)}ms`,
            },
          })
        }, deadlineMs)

        pending.set(id, { settle: settleCall, timer })
        pendingOperation.set(id, operation)

        /**
         * A write that did not reach main. A channel nobody can write to is unavailable now, not
         * slow: answering `timeout` for it would spend the whole deadline on a channel that is
         * already gone, and leave the fault invisible (R4-async-send-error-swallowed).
         */
        const writeFailed = (error: unknown): void => {
          // One trace per failure that still owes an answer: a late callback for a call the
          // deadline already settled changes nothing and says nothing.
          if (!pending.has(id)) return
          log(`browser channel: the write to main for ${id} failed (${messageOf(error)})`)
          settle(id, unavailable(operation, `the channel to main is closed (${messageOf(error)})`))
        }

        try {
          port.send(message, writeFailed)
        } catch (error) {
          writeFailed(error)
        }
      })
    },

    close,
  }
}

/**
 * The production port: the fork IPC channel this process was started on.
 *
 * `process.send` is undefined when the backend runs without a parent channel, and `connected` is
 * false the moment it closes, which is exactly the `browser_unavailable` this channel promises,
 * not a hang. The browser tools cannot be called at all without it.
 */
export function createIpcBrowserPort(): BrowserChannelPort {
  return {
    get connected() {
      return process.connected === true && typeof process.send === "function"
    },
    send(message: BackendMessage, onWriteFailed?: (error: unknown) => void): void {
      const send = process.send?.bind(process)
      if (send === undefined) throw new Error("no IPC channel to main")
      send(message, (error) => {
        // The callback form reports a write that failed after `send` returned. It is handed back to
        // the channel, which answers `browser_unavailable` at once and traces it, instead of
        // letting the caller wait out a deadline for a channel that is already dead.
        if (error === null || error === undefined) return
        onWriteFailed?.(error)
      })
    },
    onMessage(listener) {
      const handler = (message: unknown): void => listener(message)
      process.on("message", handler)
      return () => {
        process.off("message", handler)
      }
    },
  }
}
