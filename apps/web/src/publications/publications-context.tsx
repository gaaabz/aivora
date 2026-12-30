import type { JSX, ReactNode } from "react"
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"

import { useClients } from "@/clients/clients-context"
import { useLotes } from "@/lotes/lotes-context"

import {
  createPublicationsStore,
  NO_PUBLICATIONS,
  type PublicationsState,
  type PublicationsStore,
  readPublicationsBridge,
} from "./publications-store"

const POLL_MS = 1500

export interface Publications extends PublicationsState {
  readonly change: PublicationsStore["change"]
  readonly dismiss: PublicationsStore["dismiss"]
}

const idle = createPublicationsStore(undefined)

const PublicationsContext = createContext<Publications>({
  ...NO_PUBLICATIONS,
  change: idle.change,
  dismiss: idle.dismiss,
})

export function usePublications(): Publications {
  return useContext(PublicationsContext)
}

export interface PublicationsProviderProps {
  readonly initialState?: PublicationsState
  readonly children?: ReactNode
}

export function PublicationsProvider({
  initialState,
  children,
}: PublicationsProviderProps): JSX.Element {
  const { reload } = useLotes()
  const { reload: reloadClients } = useClients()
  const [store] = useState(() =>
    createPublicationsStore(
      readPublicationsBridge((globalThis as { aivora?: unknown }).aivora),
      () => {
        void reload()
        reloadClients()
      },
      initialState,
    ),
  )
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const running = state.shown?.status === "running"
  useEffect(() => {
    void store.load()
    if (!running) return
    const timer = setInterval(() => void store.load(), POLL_MS)
    return () => clearInterval(timer)
  }, [running, store])
  const value = useMemo<Publications>(
    () => ({ ...state, change: store.change, dismiss: store.dismiss }),
    [state, store],
  )
  return <PublicationsContext.Provider value={value}>{children}</PublicationsContext.Provider>
}
