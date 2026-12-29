export type ConnectionState = "connected" | "offline" | "outdated"

export interface Connection {
  readonly getSnapshot: () => ConnectionState
  readonly subscribe: (listener: () => void) => () => void
  readonly check: () => Promise<void>
}

export interface ConnectionOptions {
  readonly probe: () => Promise<ConnectionState>
  readonly onBack: () => void
  readonly confirmMs: number
  readonly retryMs: number
}

export function createConnection(options: ConnectionOptions): Connection {
  const { probe, onBack, confirmMs, retryMs } = options
  const listeners = new Set<() => void>()
  let state: ConnectionState = "connected"
  let checking: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const run = async (): Promise<void> => {
    clearTimeout(timer)
    const before = state
    let found = await probe()
    if (found === "offline" && before !== "offline") {
      await new Promise((resolve) => setTimeout(resolve, confirmMs))
      found = await probe()
    }
    state = found
    for (const listener of listeners) listener()
    if (found === "offline") timer = setTimeout(() => void check(), retryMs)
    else if (before === "offline") onBack()
  }
  const check = (): Promise<void> => {
    checking ??= run().finally(() => {
      checking = undefined
    })
    return checking
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    check,
  }
}

export function isOutdated(script: string | null | undefined, page: string | undefined): boolean {
  return typeof script === "string" && page !== undefined && !page.includes(script)
}

let shared: Connection | undefined

export function shareConnection(connection: Connection): void {
  shared = connection
}

export function sharedConnection(): Connection | undefined {
  return shared
}
