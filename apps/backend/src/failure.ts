/**
 * Boot-failure reporting over the fork IPC channel.
 *
 * Node writes IPC messages asynchronously, so `process.send()` followed by an immediate
 * `process.exit()` can drop the message: main would only see the child die with no reason.
 * This helper waits until the send has been flushed (or the channel is unusable) before the
 * caller exits. It never carries the bearer token: the message is built from errors that do
 * not contain it.
 */

const FLUSH_TIMEOUT_MS = 5_000

export function sendBootFailure(message: string): Promise<void> {
  const send = process.send?.bind(process)
  // No IPC channel: nobody to report to, so there is nothing to flush.
  if (send === undefined) return Promise.resolve()

  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    // Kept referenced on purpose: a failing boot must not exit before it can report, and
    // this bounds the wait if the parent stopped reading the channel.
    const timer = setTimeout(finish, FLUSH_TIMEOUT_MS)

    try {
      send({ type: "failed", message }, () => finish())
    } catch {
      // A closed channel cannot be reported to; let the caller exit anyway.
      finish()
    }
  })
}
