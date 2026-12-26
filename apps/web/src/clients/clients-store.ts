import type { Client, ClientDraft, ClientsBridge, ClientsOutcome } from "@aivora/contracts"

export interface ClientsState {
  readonly status: "loading" | "ready" | "error"
  readonly clients: readonly Client[]
  readonly error?: string
}

export interface ClientsStore {
  getSnapshot(): ClientsState
  subscribe(listener: () => void): () => void
  load(): Promise<void>
  save(draft: ClientDraft): Promise<string | undefined>
}

export const NO_CLIENTS_BRIDGE_MESSAGE = "Esta ventana no puede acceder a los clientes."

export const LOADING_CLIENTS: ClientsState = { status: "loading", clients: [] }

export function readClientsBridge(candidate: unknown): ClientsBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  const { listClients, saveClient } = candidate as Partial<ClientsBridge>
  return typeof listClients === "function" && typeof saveClient === "function"
    ? (candidate as ClientsBridge)
    : undefined
}

export function clientTint(color: string): string {
  return `${color}24`
}

export function initialsOf(name: string): string {
  return (name.match(/[\p{L}\p{N}]+/gu) ?? [])
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? "")
    .join("")
}

export function createClientsStore(
  bridge: ClientsBridge | undefined,
  initial: ClientsState = LOADING_CLIENTS,
): ClientsStore {
  let state = initial
  const listeners = new Set<() => void>()

  const set = (next: ClientsState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  async function request(
    call: (bridge: ClientsBridge) => Promise<ClientsOutcome>,
  ): Promise<string | undefined> {
    if (bridge === undefined) return NO_CLIENTS_BRIDGE_MESSAGE
    try {
      const outcome = await call(bridge)
      if (!outcome.ok) return outcome.refusal.message
      set({ status: "ready", clients: outcome.clients })
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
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
      const error = await request((target) => target.listClients())
      if (error !== undefined) set({ status: "error", clients: state.clients, error })
    },
    save: (draft) => request((target) => target.saveClient(draft)),
  }
}
