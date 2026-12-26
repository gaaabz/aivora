import type { JSX, ReactNode } from "react"
import { createContext, useCallback, useContext, useMemo, useState } from "react"

import type { PieceDraft } from "./piece-drafts"

export interface DraftsState {
  readonly edits: Readonly<Record<string, PieceDraft | undefined>>
  readonly requests: Readonly<Record<string, string | undefined>>
}

export interface PieceDrafts extends DraftsState {
  readonly setEdit: (
    id: string,
    update: (current: PieceDraft | undefined) => PieceDraft | undefined,
  ) => void
  readonly setRequest: (id: string, text: string) => void
  readonly clearRequest: (id: string, sent: string) => void
}

const NO_DRAFTS: DraftsState = { edits: {}, requests: {} }

const noop = (): void => undefined

const DraftsContext = createContext<PieceDrafts>({
  ...NO_DRAFTS,
  setEdit: noop,
  setRequest: noop,
  clearRequest: noop,
})

export interface PieceDraftsProviderProps {
  readonly initial?: DraftsState
  readonly children?: ReactNode
}

export function PieceDraftsProvider({
  initial = NO_DRAFTS,
  children,
}: PieceDraftsProviderProps): JSX.Element {
  const [state, setState] = useState(initial)
  const setEdit = useCallback<PieceDrafts["setEdit"]>(
    (id, update) =>
      setState((current) => ({
        ...current,
        edits: { ...current.edits, [id]: update(current.edits[id]) },
      })),
    [],
  )
  const setRequest = useCallback<PieceDrafts["setRequest"]>(
    (id, text) =>
      setState((current) => ({ ...current, requests: { ...current.requests, [id]: text } })),
    [],
  )
  const clearRequest = useCallback<PieceDrafts["clearRequest"]>(
    (id, sent) =>
      setState((current) =>
        current.requests[id] === sent
          ? { ...current, requests: { ...current.requests, [id]: undefined } }
          : current,
      ),
    [],
  )
  const value = useMemo<PieceDrafts>(
    () => ({ ...state, setEdit, setRequest, clearRequest }),
    [state, setEdit, setRequest, clearRequest],
  )
  return <DraftsContext.Provider value={value}>{children}</DraftsContext.Provider>
}

export function usePieceDrafts(): PieceDrafts {
  return useContext(DraftsContext)
}
