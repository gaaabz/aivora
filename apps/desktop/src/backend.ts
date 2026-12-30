import { type ChildProcess, fork, spawn } from "node:child_process"
import type { BackendMessage, MainMessage } from "@aivora/contracts"

/**
 * Supervision of the backend process.
 *
 * The child is forked with `execPath: process.execPath` and `ELECTRON_RUN_AS_NODE=1`, so
 * the Electron binary runs it as plain Node (a second Electron app would open a second
 * main process for nothing). The fork IPC channel gives us the readiness handshake and,
 * on its own, kills the child when main disappears.
 */

export interface BackendStartOptions {
  /** Absolute path of the bundled backend entry (`backend.cjs`). */
  readonly entry: string
  /** Bearer for this launch. Passed through the spawn environment, never argv. */
  readonly token: string
  readonly allowedOrigins: readonly string[]
  /** Where the backend keeps its state file; absent means it keeps none. */
  readonly dataDir?: string
  readonly documentsDir?: string | undefined
  readonly cwd?: string
  readonly startupTimeoutMs?: number
  readonly signal?: AbortSignal
  readonly onLog?: (line: string) => void
}

export interface BackendExit {
  readonly code: number | null
  readonly signal: string | null
}

export interface BackendHandle {
  readonly token: string
  readonly exited: Promise<BackendExit>
  readonly port: number
  readonly pid: number
  /**
   * Sends one message to the child over the fork IPC channel — the channel the handshake already
   * uses, not a second transport (S5 c). Throws when the channel is closed, which is a caller's
   * refusal to report rather than a call to wait on.
   */
  send(message: MainMessage): void
  /**
   * Listens for what the child sends after the handshake. The handshake's own messages never
   * reach this listener; returns the unsubscribe.
   */
  onMessage(listener: (message: unknown) => void): () => void
  /**
   * Closes the IPC channel, which the backend takes as its order to save and leave, and resolves
   * only when the child is gone. After the grace period the child is killed with its process tree.
   * Idempotent: repeated calls share one teardown.
   */
  stop(): Promise<void>
}

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000
const KILL_GRACE_MS = 10_000

function isReadyMessage(message: unknown): message is Extract<BackendMessage, { type: "ready" }> {
  if (typeof message !== "object" || message === null) return false
  const candidate = message as { type?: unknown; port?: unknown }
  return (
    candidate.type === "ready" &&
    typeof candidate.port === "number" &&
    Number.isInteger(candidate.port) &&
    candidate.port > 0 &&
    candidate.port < 65_536
  )
}

function isFailureMessage(
  message: unknown,
): message is Extract<BackendMessage, { type: "failed" }> {
  if (typeof message !== "object" || message === null) return false
  const candidate = message as { type?: unknown; message?: unknown }
  return candidate.type === "failed" && typeof candidate.message === "string"
}

function isRunning(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null
}

function forceKill(child: ChildProcess): void {
  if (!isRunning(child)) return
  const killAlone = (): void => {
    if (isRunning(child)) child.kill("SIGKILL")
  }
  if (process.platform !== "win32") {
    killAlone()
    return
  }
  const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  })
  killer.once("error", killAlone)
  killer.once("exit", killAlone)
}

export function startBackend(options: BackendStartOptions): Promise<BackendHandle> {
  const timeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS
  const log = options.onLog ?? (() => {})

  return new Promise<BackendHandle>((resolve, reject) => {
    const child: ChildProcess = fork(options.entry, [], {
      execPath: process.execPath,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: {
        ...process.env,
        // The child must be Node, not another Electron app.
        ELECTRON_RUN_AS_NODE: "1",
        AIVORA_BACKEND_TOKEN: options.token,
        AIVORA_ALLOWED_ORIGINS: JSON.stringify(options.allowedOrigins),
        ...(options.dataDir === undefined ? {} : { AIVORA_DATA_DIR: options.dataDir }),
        AIVORA_DOCUMENTS_DIR: options.documentsDir ?? "",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    })

    let settled = false
    let stderrTail = ""
    /** What the child sends after the handshake, which is only ever the browser channel (S5 c). */
    const listeners = new Set<(message: unknown) => void>()

    const send = (message: MainMessage): void => {
      const write = child.send?.bind(child)
      if (write === undefined || child.connected === false) {
        throw new Error("the channel to the backend is closed")
      }
      write(message)
    }

    const onMessage = (listener: (message: unknown) => void): (() => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }

    /**
     * Stops the child and resolves only once it is gone.
     *
     * The forced escalation is referenced on purpose: a host that quits as soon as the
     * teardown is requested (Electron tears its loop down at quit instead of waiting for
     * child handles) would otherwise leave before the escalation fired, and a child that
     * ignores the order would outlive it. Returning a promise lets the quit path hold itself
     * open for exactly that window.
     */
    let stopping: Promise<void> | undefined
    const requestStop = (): Promise<void> => {
      if (stopping !== undefined) return stopping
      if (child.exitCode !== null || child.signalCode !== null) {
        stopping = Promise.resolve()
        return stopping
      }

      stopping = new Promise<void>((resolveStop) => {
        let done = false
        let grace: ReturnType<typeof setTimeout> | undefined

        const finish = (): void => {
          if (done) return
          done = true
          if (grace !== undefined) clearTimeout(grace)
          resolveStop()
        }

        child.once("exit", finish)
        // The child may have died between the check above and this listener.
        if (child.exitCode !== null || child.signalCode !== null) {
          finish()
          return
        }

        if (child.connected) child.disconnect()

        grace = setTimeout(() => forceKill(child), KILL_GRACE_MS)
      })

      return stopping
    }

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", cancel)
      reject(error)
    }

    const cancel = (): void => {
      void requestStop().then(() => fail(new Error("backend startup was cancelled")))
    }
    options.signal?.addEventListener("abort", cancel, { once: true })
    if (options.signal?.aborted) cancel()

    const exited = new Promise<BackendExit>((resolveExit) => {
      child.once("exit", (code, signal) => resolveExit({ code, signal }))
    })

    const timer = setTimeout(() => {
      fail(
        new Error(
          `backend did not announce a port within ${String(timeoutMs)}ms${stderrTail ? `: ${stderrTail}` : ""}`,
        ),
      )
      forceKill(child)
    }, timeoutMs)
    timer.unref()

    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (line.trim().length > 0) log(`backend: ${line}`)
      }
    })

    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-2_000)
      for (const line of chunk.split("\n")) {
        if (line.trim().length > 0) log(`backend(stderr): ${line}`)
      }
    })

    child.on("message", (message: unknown) => {
      if (isReadyMessage(message)) {
        if (settled || options.signal?.aborted) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener("abort", cancel)
        resolve({
          token: options.token,
          exited,
          port: message.port,
          pid: child.pid ?? -1,
          send,
          onMessage,
          stop: requestStop,
        })
        return
      }

      if (isFailureMessage(message)) {
        fail(new Error(`backend failed to start: ${message.message}`))
        forceKill(child)
        return
      }

      // Anything else is post-handshake traffic: the browser channel's calls (S5 c).
      for (const listener of [...listeners]) listener(message)
    })

    child.on("error", (error) => {
      fail(new Error(`backend could not be spawned: ${error.message}`))
    })

    child.on("exit", (code, signal) => {
      fail(
        new Error(
          `backend exited during startup (code=${String(code)} signal=${String(signal)})${stderrTail ? `: ${stderrTail}` : ""}`,
        ),
      )
    })
  })
}

/**
 * How a startup failure is routed once it reaches Electron main.
 *
 * `app.exit(code)` skips `before-quit`, so it must never be used while a backend child
 * is live: that would skip the explicit order-then-escalate teardown and leave the
 * child to the IPC channel closing. With a live handle the failure goes through the
 * graceful quit path, which stops the child first (`backend.stop()` is idempotent, so
 * the `before-quit` handler stopping it again is harmless).
 */
export interface MainFailureRoute {
  /** Stops the live backend child; omitted when nothing was started. */
  readonly stopBackend?: () => void
  readonly gracefulQuit: () => void
  readonly hardExit: (code: number) => void
}

export function routeMainFailure(route: MainFailureRoute, exitCode = 1): void {
  if (route.stopBackend === undefined) {
    route.hardExit(exitCode)
    return
  }
  route.stopBackend()
  route.gracefulQuit()
}

/**
 * Holds a quit open until the backend teardown it scheduled has finished (R4-005).
 *
 * `BackendHandle.stop()` schedules a forced escalation and keeps it reachable, but the
 * quit itself still has to wait for it: Electron leaves as soon as the quit cycle ends,
 * and a pending timer does not hold that back. So the first `before-quit` is cancelled,
 * the quit is reissued once the child is gone, and a quit asked for while the teardown
 * runs joins it instead of leaving early.
 */
export interface QuitGuard {
  /**
   * Decides what `before-quit` does. Returns `true` when the caller must call
   * `event.preventDefault()`: a teardown is now running (or was just joined) and `quit`
   * will be called once the child is gone. Returns `false` when the quit may proceed —
   * there is no child to stop, or the teardown already finished.
   */
  intercept(handle: Pick<BackendHandle, "stop"> | undefined, quit: () => void): boolean
}

export function createQuitGuard(): QuitGuard {
  let stopping: Promise<void> | undefined
  let finished = false

  return {
    intercept(handle, quit) {
      if (handle === undefined || finished) return false
      if (stopping === undefined) {
        const teardown = handle.stop()
        stopping = teardown
        const release = (): void => {
          finished = true
          quit()
        }
        // `stop()` does not reject by contract; a failure still must not strand the quit.
        void teardown.then(release, release)
      }
      return true
    },
  }
}
