import type { LotesBridge, LotesOutcome, LotesSnapshot, PersonLoteCommand } from "@aivora/contracts"

export interface LotesState extends LotesSnapshot {
  readonly status: "loading" | "ready" | "error"
  readonly error?: string
}

export type ChangeLote = (command: PersonLoteCommand) => Promise<LotesOutcome>

export interface LotesStore {
  getSnapshot(): LotesState
  subscribe(listener: () => void): () => void
  readonly load: () => Promise<void>
  readonly change: ChangeLote
}

export const NO_LOTES_BRIDGE_MESSAGE = "Esta ventana no puede acceder a los lotes."

export const STALE_PIECE_MESSAGE =
  "La pieza cambió mientras la tenías abierta. Ya ves la versión actual: revísala y repite el cambio."

export const LOADING_LOTES: LotesState = { status: "loading", lotes: [], pieces: [] }

export function readLotesBridge(candidate: unknown): LotesBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  const { listLotes, changeLote } = candidate as Partial<LotesBridge>
  return typeof listLotes === "function" && typeof changeLote === "function"
    ? (candidate as LotesBridge)
    : undefined
}

function merged<T extends { readonly id: string }>(
  current: readonly T[],
  changed: readonly T[],
): readonly T[] {
  const byId = new Map(current.map((entry) => [entry.id, entry]))
  for (const entry of changed) byId.set(entry.id, entry)
  return [...byId.values()]
}

export function createLotesStore(
  bridge: LotesBridge | undefined,
  initial: LotesState = LOADING_LOTES,
): LotesStore {
  let state = initial
  let queue: Promise<unknown> = Promise.resolve()
  const listeners = new Set<() => void>()

  const set = (next: LotesState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task)
    queue = result.catch(() => undefined)
    return result
  }

  async function request(
    call: (bridge: LotesBridge) => Promise<LotesOutcome>,
  ): Promise<LotesOutcome> {
    if (bridge === undefined) {
      return { ok: false, refusal: { code: "no_backend", message: NO_LOTES_BRIDGE_MESSAGE } }
    }
    try {
      return await call(bridge)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, refusal: { code: "lotes_failed", message } }
    }
  }

  async function refresh(): Promise<boolean> {
    const outcome = await request((target) => target.listLotes())
    set(
      outcome.ok
        ? { status: "ready", lotes: outcome.lotes, pieces: outcome.pieces }
        : { ...state, status: "error", error: outcome.refusal.message },
    )
    return outcome.ok
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load: () =>
      enqueue(async () => {
        await refresh()
      }),
    change: (command) =>
      enqueue(async () => {
        const outcome = await request((target) => target.changeLote(command))
        if (outcome.ok) {
          set({
            ...state,
            lotes: merged(state.lotes, outcome.lotes),
            pieces: merged(state.pieces, outcome.pieces),
          })
          return outcome
        }
        const reloaded = await refresh()
        return reloaded && outcome.refusal.code === "stale_revision"
          ? { ok: false, refusal: { code: "stale_revision", message: STALE_PIECE_MESSAGE } }
          : outcome
      }),
  }
}
