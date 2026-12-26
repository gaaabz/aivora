import type { JSX, ReactNode } from "react"
import { createContext, useCallback, useContext, useMemo, useState } from "react"

import {
  closeLote,
  LOTE_CLOSED,
  type LoteState,
  openLote,
  selectLote,
  toggleLote,
} from "./lote-model"

export interface LoteControls {
  readonly state: LoteState
  readonly open: (id?: string) => void
  readonly close: () => void
  readonly toggle: () => void
  readonly select: (id: string) => void
}

const noop = (): void => undefined

const LoteContext = createContext<LoteControls>({
  state: LOTE_CLOSED,
  open: noop,
  close: noop,
  toggle: noop,
  select: noop,
})

export interface LoteProviderProps {
  readonly initial?: LoteState
  readonly children?: ReactNode
}

export function LoteProvider({ initial = LOTE_CLOSED, children }: LoteProviderProps): JSX.Element {
  const [state, setState] = useState<LoteState>(initial)
  const open = useCallback((id?: string) => setState((current) => openLote(current, id)), [])
  const close = useCallback(() => setState(closeLote), [])
  const toggle = useCallback(() => setState(toggleLote), [])
  const select = useCallback((id: string) => setState((current) => selectLote(current, id)), [])
  const value = useMemo<LoteControls>(
    () => ({ state, open, close, toggle, select }),
    [state, open, close, toggle, select],
  )
  return <LoteContext.Provider value={value}>{children}</LoteContext.Provider>
}

export function useLote(): LoteControls {
  return useContext(LoteContext)
}
