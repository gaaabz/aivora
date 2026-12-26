/**
 * Second net for parent death.
 *
 * The first net is `process.on("disconnect")`: when main dies its end of the fork
 * IPC channel closes and Node emits `disconnect`. That covers a clean crash and also a
 * parent that dies while this process is still booting (main always forks with an IPC
 * channel). The second net is this watchdog: it remembers the parent pid observed at
 * startup, compares it with the live parent, and probes that pid. If main is killed with
 * SIGKILL after the boot handshake, this backend is reparented, the comparison misses,
 * and the process exits instead of lingering on the user's loopback.
 */

export interface ParentWatchdogOptions {
  readonly onDead: () => void
  readonly checkIntervalMs?: number
  readonly parentPid?: number
}

export function installParentDeathWatchdog(options: ParentWatchdogOptions): () => void {
  const parentPid = options.parentPid ?? process.ppid
  const interval = options.checkIntervalMs ?? 500

  let stopped = false
  let timer: ReturnType<typeof setInterval> | undefined

  const stop = (): void => {
    if (stopped) return
    stopped = true
    if (timer !== undefined) clearInterval(timer)
  }

  const check = (): void => {
    if (stopped) return
    if (process.ppid !== parentPid || !isProcessAlive(parentPid)) {
      stop()
      options.onDead()
    }
  }

  timer = setInterval(check, interval)
  // The interval alone must not keep this process alive.
  timer.unref()

  return stop
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
