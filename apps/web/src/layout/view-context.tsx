import type { JSX, ReactNode } from "react"
import { createContext, useCallback, useContext, useMemo, useState } from "react"

import { DEFAULT_VIEW, type View } from "./views"

export interface ActiveView {
  readonly view: View
  readonly setView: (view: View) => void
}

const ViewContext = createContext<ActiveView | null>(null)

export interface ViewProviderProps {
  readonly initialView?: View
  readonly children?: ReactNode
}

export function ViewProvider({
  initialView = DEFAULT_VIEW,
  children,
}: ViewProviderProps): JSX.Element {
  const [active, setActive] = useState<{ readonly view: View }>({ view: initialView })
  const setView = useCallback((view: View) => setActive({ view }), [])
  const value = useMemo<ActiveView>(() => ({ view: active.view, setView }), [active, setView])
  return <ViewContext.Provider value={value}>{children}</ViewContext.Provider>
}

export function useActiveView(): ActiveView {
  const value = useContext(ViewContext)
  if (value === null) throw new Error("useActiveView must be used inside <ViewProvider>")
  return value
}
