import type { Client } from "@aivora/contracts"
import type { JSX, ReactNode } from "react"
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { ClientDialog, type SaveClient } from "./client-dialog"
import {
  type ClientsState,
  createClientsStore,
  LOADING_CLIENTS,
  readClientsBridge,
} from "./clients-store"

export interface Clients extends ClientsState {
  readonly editing: boolean
  readonly reload: () => void
  readonly openForm: (client?: Client, onCreated?: (client: Client) => void) => void
}

const ClientsContext = createContext<Clients>({
  ...LOADING_CLIENTS,
  editing: false,
  reload: () => undefined,
  openForm: () => undefined,
})

export function useClients(): Clients {
  return useContext(ClientsContext)
}

interface ClientFormRequest {
  readonly client?: Client
  readonly onCreated?: (client: Client) => void
}

export function createdClient(
  before: readonly Client[],
  after: readonly Client[],
  name: string,
): Client | undefined {
  const known = new Set(before.map((client) => client.id))
  return after.findLast((client) => !known.has(client.id) && client.name === name)
}

export interface ClientsProviderProps {
  readonly initialState?: ClientsState
  readonly children?: ReactNode
}

export function ClientsProvider({ initialState, children }: ClientsProviderProps): JSX.Element {
  const [store] = useState(() =>
    createClientsStore(
      readClientsBridge((globalThis as { aivora?: unknown }).aivora),
      initialState,
    ),
  )
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const opener = useRef<Element | null>(null)
  const [form, setForm] = useState<ClientFormRequest | null>(null)
  useEffect(() => {
    void store.load()
  }, [store])
  const editing = form !== null
  const value = useMemo<Clients>(
    () => ({
      ...state,
      editing,
      reload: () => void store.load(),
      openForm: (client, onCreated) => {
        opener.current = document.activeElement
        setForm({
          ...(client === undefined ? {} : { client }),
          ...(onCreated === undefined ? {} : { onCreated }),
        })
      },
    }),
    [state, store, editing],
  )
  const save: SaveClient = async (draft) => {
    const before = store.getSnapshot().clients
    const failure = await store.save(draft)
    if (failure === undefined && draft.id === undefined) {
      const created = createdClient(before, store.getSnapshot().clients, draft.name)
      if (created !== undefined) form?.onCreated?.(created)
    }
    return failure
  }
  return (
    <ClientsContext.Provider value={value}>
      {children}
      <ClientDialog
        form={form}
        onSave={save}
        onClose={() => setForm(null)}
        onClosed={() => {
          if (opener.current instanceof HTMLElement) opener.current.focus()
        }}
      />
    </ClientsContext.Provider>
  )
}
