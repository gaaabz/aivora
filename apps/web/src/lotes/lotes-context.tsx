import type { JSX, ReactNode } from "react"
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"

import {
  createLotesStore,
  LOADING_LOTES,
  type LotesState,
  type LotesStore,
  readLotesBridge,
} from "./lotes-store"

export interface Lotes extends LotesState {
  readonly reload: LotesStore["load"]
  readonly change: LotesStore["change"]
}

const idle = createLotesStore(undefined)

const LotesContext = createContext<Lotes>({
  ...LOADING_LOTES,
  reload: idle.load,
  change: idle.change,
})

export function useLotes(): Lotes {
  return useContext(LotesContext)
}

export interface LotesProviderProps {
  readonly initialState?: LotesState
  readonly children?: ReactNode
}

export function LotesProvider({ initialState, children }: LotesProviderProps): JSX.Element {
  const [store] = useState(() =>
    createLotesStore(readLotesBridge((globalThis as { aivora?: unknown }).aivora), initialState),
  )
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    void store.load()
  }, [store])
  const value = useMemo<Lotes>(
    () => ({ ...state, reload: store.load, change: store.change }),
    [state, store],
  )
  return <LotesContext.Provider value={value}>{children}</LotesContext.Provider>
}
