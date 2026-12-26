import type { BackendHandle } from "./backend.ts"

export const MAX_RESTARTS = 3
const RESTART_DELAY_MS = 500
const STABLE_MS = 60_000

export interface BackendSupervisorOptions {
  readonly start: (signal: AbortSignal) => Promise<BackendHandle>
  readonly onRestarted: (handle: BackendHandle) => void
  readonly onGiveUp: () => void
  readonly onLog?: (line: string) => void
  readonly restartDelayMs?: number
  readonly stableMs?: number
}

export interface BackendSupervisor {
  start(): Promise<BackendHandle>
  current(): BackendHandle | undefined
  retry(): void
  stop(): Promise<void>
}

export function createBackendSupervisor(options: BackendSupervisorOptions): BackendSupervisor {
  const log = options.onLog ?? (() => {})
  const restartDelayMs = options.restartDelayMs ?? RESTART_DELAY_MS
  const stableMs = options.stableMs ?? STABLE_MS
  const cancelled = new AbortController()

  let current: BackendHandle | undefined
  let launching: Promise<BackendHandle> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  async function launch(): Promise<BackendHandle> {
    const handle = await options.start(cancelled.signal)
    const readyAt = Date.now()
    current = handle
    log(`backend ready on 127.0.0.1:${String(handle.port)} (pid ${String(handle.pid)})`)
    void handle.exited.then(({ code, signal }) => {
      current = undefined
      if (cancelled.signal.aborted) return
      log(`backend died (code=${String(code)} signal=${String(signal)})`)
      if (Date.now() - readyAt >= stableMs) failures = 0
      recover()
    })
    return handle
  }

  function relaunch(): void {
    launching = launch()
    launching.then(
      (handle) => {
        if (!cancelled.signal.aborted) options.onRestarted(handle)
      },
      (error: unknown) => {
        if (cancelled.signal.aborted) return
        log(`backend did not restart: ${error instanceof Error ? error.message : String(error)}`)
        recover()
      },
    )
  }

  function recover(): void {
    if (failures >= MAX_RESTARTS) {
      log(`backend gave up after ${String(failures)} restarts in a row`)
      options.onGiveUp()
      return
    }
    failures += 1
    log(`restarting the backend (${String(failures)} of ${String(MAX_RESTARTS)})`)
    timer = setTimeout(relaunch, restartDelayMs * 2 ** (failures - 1))
  }

  return {
    start() {
      launching = launch()
      return launching
    },
    current: () => current,
    retry() {
      if (cancelled.signal.aborted) return
      failures = 0
      relaunch()
    },
    async stop() {
      cancelled.abort()
      clearTimeout(timer)
      await launching?.catch(() => undefined)
      await current?.stop()
    },
  }
}
