import type { ChildProcess } from "node:child_process"
import type { Readable, Writable } from "node:stream"
import type { AcpMessage, AcpNotification } from "@aivora/contracts"

/**
 * The ACP wire over a child process' stdio (contract §2 / S4 e, S4 f).
 *
 * §2 makes ACP the only agent boundary and the harness its client. This file is that client's
 * transport and nothing else: ACP's framing is one JSON-RPC 2.0 message per line (the `ndJsonRpc`
 * serialization its reference implementation uses), the harness sends requests and notifications,
 * and everything the peer sends back is handed to the session verbatim.
 *
 * What it deliberately does not do:
 *  - **interpret** an update: §2 forbids summarising or rewriting the stream, so a notification is
 *    delivered as the envelope that arrived and the session persists it as such,
 *  - decide what a session means: a response settles a request, a notification goes to the
 *    handlers, a closed stream is a closure — the session owns the state machine,
 *  - keep a peer alive past its session: `terminate` is bounded (SIGTERM, then SIGKILL), because
 *    §8's kill switch has to be able to promise the process is gone.
 *
 * A line that is not JSON, a message that is neither a response nor a notification, a dead stdin:
 * each is a protocol failure the transport reports as a closure, never as a silently dropped line.
 * That is the same strictness the reference client applies, and it is what turns a broken peer
 * into a live session's legible `failed` instead of a session that waits forever.
 */

/** How long a request waits for its answer when the caller names no deadline. */
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
/** How long a SIGKILLed peer may take to report its exit before the transport stops waiting. */
const KILL_WAIT_MS = 2_000

/** The peer can no longer answer: its stream closed, its process exited, or its stdin died. */
export class AcpPeerClosedError extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = "AcpPeerClosedError"
  }
}

/** The peer answered a request with a JSON-RPC error: it is alive and refused. */
export class AcpRpcError extends Error {
  // No parameter property: Node's strip-only type stripping refuses that syntax at load time.
  readonly rpcCode: number

  constructor(rpcCode: number, message: string) {
    super(message)
    this.name = "AcpRpcError"
    this.rpcCode = rpcCode
  }
}

/** The peer did not answer a request in the time it was given. */
export class AcpTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AcpTimeoutError"
  }
}

export interface AcpRequestOptions {
  /** Overrides the transport's default; a turn has no deadline because its end is an event. */
  readonly timeoutMs?: number
}

/**
 * One ACP peer, as the session layer uses it. Every method is observation of the real process:
 * there is no in-memory fake on this path, which is why a test can spawn the scripted peer and
 * still exercise the code the live adapter will use.
 */
export interface AcpTransport {
  /** The peer's pid, for the session's own reporting and for a liveness check. */
  readonly pid?: number
  /** Sends one request and answers its result, or rejects with one of the three errors above. */
  request(method: string, params: unknown, options?: AcpRequestOptions): Promise<unknown>
  /** Sends one notification; a no-op once the peer is gone, which the close handlers report. */
  notify(method: string, params: unknown): void
  /** Every notification the peer sends, in arrival order. Returns the unsubscribe. */
  onNotification(handler: (notification: AcpNotification) => void): () => void
  /** The first closure only, with prose naming what was observed. Returns the unsubscribe. */
  onClose(handler: (detail: string) => void): () => void
  /**
   * Closes the session the way an ACP client does in v1 — the peer's input ends, so it drains and
   * exits. Falls back to signals after `graceMs`, and always answers what it observed.
   */
  close(graceMs: number): Promise<string>
  /** Ends the peer: SIGTERM, then SIGKILL after `graceMs`. Always answers what it observed. */
  terminate(graceMs: number): Promise<string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Reads one line of the stream as a JSON-RPC message, or `undefined` when it is neither. */
function readMessage(line: string): AcpMessage | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  const id = parsed.id
  if (typeof id === "number" && ("result" in parsed || isRecord(parsed.error))) {
    return parsed as unknown as AcpMessage
  }
  if (typeof parsed.method === "string") return parsed as unknown as AcpMessage
  return undefined
}

/** A child's piped stdio, or a harness defect: without both pipes there is no stream to speak. */
function pipedStdio(child: ChildProcess): {
  readonly writable: Writable
  readonly readable: Readable
} {
  const { stdin, stdout } = child
  if (stdin === null || stdout === null) {
    throw new TypeError("an ACP transport needs a child spawned with piped stdin and stdout")
  }
  return { writable: stdin, readable: stdout }
}

export function createStdioTransport(
  child: ChildProcess,
  options: { readonly requestTimeoutMs?: number } = {},
): AcpTransport {
  const { writable, readable } = pipedStdio(child)

  const pid = child.pid
  const defaultTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const notificationHandlers = new Set<(notification: AcpNotification) => void>()
  const closeHandlers = new Set<(detail: string) => void>()
  const pending = new Map<
    number,
    { readonly resolve: (result: unknown) => void; readonly reject: (error: Error) => void }
  >()
  const exitWaiters: (() => void)[] = []

  let nextId = 1
  let exited: { readonly code: number | null; readonly signal: string | null } | undefined
  let closed: string | undefined

  /** Prose naming the peer, used in every closure detail the session reports. */
  const who = pid === undefined ? "the peer" : `peer ${pid}`

  function exitedDetail(): string {
    if (exited === undefined) return `${who} has not exited`
    const { code, signal } = exited
    if (signal !== null) return `${who} exited on ${signal}`
    return `${who} exited (code ${String(code)})`
  }

  /**
   * Marks the peer unreachable, once. The pending requests reject first and the close handlers run
   * after, so a handler sees a transport that already answers "closed" rather than one that may
   * still settle something.
   */
  function fail(detail: string): void {
    if (closed !== undefined) return
    closed = detail
    for (const [id, request] of pending) {
      pending.delete(id)
      request.reject(new AcpPeerClosedError(detail))
    }
    for (const handler of closeHandlers) handler(detail)
  }

  function write(message: AcpMessage): void {
    if (closed !== undefined) return
    try {
      writable.write(`${JSON.stringify(message)}\n`)
    } catch {
      // A dead pipe is a closed peer; the failure is reported once, by `fail`.
      fail(`${who} cannot be written to`)
    }
  }

  function dispatch(message: AcpMessage): void {
    if ("method" in message) {
      for (const handler of notificationHandlers) handler(message as AcpNotification)
      return
    }
    const request = pending.get(message.id)
    if (request === undefined) return // A late answer to a request nobody waits on: ignored.
    pending.delete(message.id)
    if ("error" in message) {
      request.reject(new AcpRpcError(message.error.code, message.error.message))
      return
    }
    request.resolve(message.result)
  }

  let buffer = ""
  readable.setEncoding("utf8")
  readable.on("data", (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf("\n")
    while (newline !== -1) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.trim().length > 0) {
        const message = readMessage(line)
        // The content is never echoed: a peer's line may hold anything, and §6 keeps a peer's text
        // out of the harness's own words.
        if (message === undefined) fail(`${who} sent a line that is not an ACP message`)
        else dispatch(message)
      }
      newline = buffer.indexOf("\n")
    }
  })

  // `close`, not `exit`: only once every stdio stream is closed has the whole stream been read,
  // so a peer that writes its last update and exits cannot lose it to the bookkeeping.
  child.on("close", (code, signal) => {
    exited = { code, signal }
    for (const waiter of exitWaiters.splice(0)) waiter()
    fail(exitedDetail())
  })

  writable.on("error", () => fail(`${who}'s stdin closed`))

  function waitForExit(timeoutMs: number): Promise<string | undefined> {
    if (exited !== undefined) return Promise.resolve(exitedDetail())
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const waiter = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        resolve(exitedDetail())
      }
      exitWaiters.push(waiter)
      timer = setTimeout(
        () => {
          const index = exitWaiters.indexOf(waiter)
          if (index !== -1) exitWaiters.splice(index, 1)
          resolve(undefined)
        },
        Math.max(timeoutMs, 0),
      )
      timer.unref()
    })
  }

  function signal(name: NodeJS.Signals): void {
    try {
      child.kill(name)
    } catch {
      // Already gone, or not ours to signal: the exit wait below is what decides.
    }
  }

  return {
    pid,

    request(method: string, params: unknown, requestOptions?: AcpRequestOptions): Promise<unknown> {
      if (closed !== undefined) return Promise.reject(new AcpPeerClosedError(closed))
      const id = nextId
      nextId += 1
      const timeoutMs = requestOptions?.timeoutMs ?? defaultTimeoutMs

      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        if (timeoutMs > 0) {
          const timer = setTimeout(() => {
            if (!pending.delete(id)) return
            reject(new AcpTimeoutError(`${who} did not answer ${method} within ${timeoutMs}ms`))
          }, timeoutMs)
          // A deadline must not be a reason for the process to stay alive.
          timer.unref()
        }
        write({ jsonrpc: "2.0", id, method, params })
      })
    },

    notify(method: string, params: unknown): void {
      write({ jsonrpc: "2.0", method, params })
    },

    onNotification(handler): () => void {
      notificationHandlers.add(handler)
      return () => notificationHandlers.delete(handler)
    },

    onClose(handler): () => void {
      if (closed !== undefined) {
        handler(closed)
        return () => {}
      }
      closeHandlers.add(handler)
      return () => closeHandlers.delete(handler)
    },

    async close(graceMs: number): Promise<string> {
      if (exited !== undefined) return exitedDetail()
      try {
        writable.end()
      } catch {
        // A stdin that cannot be ended is a peer that is already gone; the wait decides below.
      }
      const drained = await waitForExit(graceMs)
      if (drained !== undefined) return `${drained} after its stdin closed`
      const terminated = await terminatePeer(graceMs)
      return `it did not exit ${graceMs}ms after its stdin closed; ${terminated}`
    },

    terminate(graceMs: number): Promise<string> {
      return terminatePeer(graceMs)
    },
  }

  async function terminatePeer(graceMs: number): Promise<string> {
    if (exited !== undefined) return exitedDetail()
    signal("SIGTERM")
    const onTerm = await waitForExit(graceMs)
    if (onTerm !== undefined) return onTerm
    signal("SIGKILL")
    const onKill = await waitForExit(KILL_WAIT_MS)
    if (onKill !== undefined) return onKill
    return `${who} did not report its exit ${Math.max(KILL_WAIT_MS, 0)}ms after SIGKILL`
  }
}
