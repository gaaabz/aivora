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

import { NewClientDialog, type SaveClient } from "./client-dialog"
import {
  type ClientsState,
  createClientsStore,
  LOADING_CLIENTS,
  readClientsBridge,
} from "./clients-store"

export interface Clients extends ClientsState {
  readonly editing: boolean
  readonly setEditing: (editing: boolean) => void
  readonly save: SaveClient
  readonly reload: () => void
  readonly openForm: (_?: undefined, onCreated?: (client: Client) => void) => void
}

const ClientsContext = createContext<Clients>({
  ...LOADING_CLIENTS,
  editing: false,
  setEditing: () => undefined,
  save: async () => undefined,
  reload: () => undefined,
  openForm: () => undefined,
})

export function useClients(): Clients {
  return useContext(ClientsContext)
}

interface NewClientRequest {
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
  const [form, setForm] = useState<NewClientRequest | null>(null)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    void store.load()
  }, [store])
  const value = useMemo<Clients>(
    () => ({
      ...state,
      editing,
      setEditing,
      save: store.save,
      reload: () => void store.load(),
      openForm: (_, onCreated) => {
        opener.current = document.activeElement
        setForm(onCreated === undefined ? {} : { onCreated })
      },
    }),
    [state, store, editing],
  )
  const save: SaveClient = async (draft) => {
    const before = store.getSnapshot().clients
    const failure = await store.save(draft)
    if (failure === undefined) {
      const created = createdClient(before, store.getSnapshot().clients, draft.name)
      if (created !== undefined) form?.onCreated?.(created)
    }
    return failure
  }
  return (
    <ClientsContext.Provider value={value}>
      {children}
      <NewClientDialog
        open={form !== null}
        onSave={save}
        onClose={() => setForm(null)}
        onClosed={() => {
          if (opener.current instanceof HTMLElement) opener.current.focus()
        }}
      />
    </ClientsContext.Provider>
  )
}
