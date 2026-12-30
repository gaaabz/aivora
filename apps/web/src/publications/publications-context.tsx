import type { Publication } from "@aivora/contracts"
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
import { isRemote } from "@/remote/only-on-computer"

import {
  createPublicationsStore,
  NO_PUBLICATIONS,
  type PublicationsState,
  type PublicationsStore,
  readPublicationsBridge,
} from "./publications-store"

const POLL_MS = 1500

export type PublicationChoice =
  | { readonly id: string; readonly place: "panel" | "floating" }
  | { readonly id: string; readonly place: "hidden"; readonly need: string | undefined }

export type PublicationPlace = PublicationChoice["place"]

export function publicationPlace(
  shown: Publication | undefined,
  choice: PublicationChoice | undefined,
  remote: boolean,
): PublicationPlace | undefined {
  if (shown === undefined) return undefined
  if (remote || shown.status !== "running") return "panel"
  if (choice?.id !== shown.id) return "floating"
  return choice.place === "hidden" && choice.need !== shown.request?.need
    ? "floating"
    : choice.place
}

export interface Publications extends PublicationsState {
  readonly place?: PublicationPlace | undefined
  readonly setPlace: (place: PublicationPlace) => void
  readonly change: PublicationsStore["change"]
  readonly dismiss: PublicationsStore["dismiss"]
}

const idle = createPublicationsStore(undefined)

const PublicationsContext = createContext<Publications>({
  ...NO_PUBLICATIONS,
  setPlace: () => undefined,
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
  const [choice, setChoice] = useState<PublicationChoice>()
  const value = useMemo<Publications>(() => {
    const { shown } = state
    return {
      ...state,
      change: store.change,
      dismiss: store.dismiss,
      place: publicationPlace(shown, choice, isRemote()),
      setPlace: (place) => {
        if (shown === undefined) return
        const { id, request } = shown
        setChoice(place === "hidden" ? { id, place, need: request?.need } : { id, place })
      },
    }
  }, [state, store, choice])
  return <PublicationsContext.Provider value={value}>{children}</PublicationsContext.Provider>
}
