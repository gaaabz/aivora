import type {
  Publication,
  PublicationCommand,
  PublicationsBridge,
  PublicationsOutcome,
} from "@aivora/contracts"

export interface PublicationsState {
  readonly publications: readonly Publication[]
  readonly shown?: Publication
}

export interface PublicationsStore {
  getSnapshot(): PublicationsState
  subscribe(listener: () => void): () => void
  readonly load: () => Promise<void>
  readonly change: (command: PublicationCommand) => Promise<string | undefined>
  readonly dismiss: () => void
}

export const NO_PUBLICATIONS_BRIDGE_MESSAGE = "Esta ventana no puede publicar."
export const NO_PUBLICATIONS: PublicationsState = { publications: [] }

export function readPublicationsBridge(candidate: unknown): PublicationsBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  const { listPublications, changePublication } = candidate as Partial<PublicationsBridge>
  return typeof listPublications === "function" && typeof changePublication === "function"
    ? (candidate as PublicationsBridge)
    : undefined
}

export function lastPublication(
  publications: readonly Publication[],
  pieceId: string,
): Publication | undefined {
  return publications.filter((publication) => publication.pieceId === pieceId).at(-1)
}

export function createPublicationsStore(
  bridge: PublicationsBridge | undefined,
  onEnded: () => void = () => undefined,
  initial: PublicationsState = NO_PUBLICATIONS,
): PublicationsStore {
  let state = initial
  let queue: Promise<unknown> = Promise.resolve()
  const listeners = new Set<() => void>()

  const set = (next: PublicationsState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  function receive(publications: readonly Publication[]): void {
    const running = publications.find(({ status }) => status === "running")
    const before = state.shown
    const shown = running ?? publications.find(({ id }) => id === before?.id)
    set({ publications, ...(shown === undefined ? {} : { shown }) })
    if (before?.status === "running" && shown?.status !== "running") onEnded()
  }

  function request(
    call: (bridge: PublicationsBridge) => Promise<PublicationsOutcome>,
  ): Promise<string | undefined> {
    const result = queue.then(async () => {
      if (bridge === undefined) return NO_PUBLICATIONS_BRIDGE_MESSAGE
      try {
        const outcome = await call(bridge)
        if (!outcome.ok) return outcome.refusal.message
        receive(outcome.publications)
        return undefined
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    })
    queue = result
    return result
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async load() {
      await request((target) => target.listPublications())
    },
    change: (command) => request((target) => target.changePublication(command)),
    dismiss() {
      if (state.shown?.status !== "running") set({ publications: state.publications })
    },
  }
}
