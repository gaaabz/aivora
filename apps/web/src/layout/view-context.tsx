import type { JSX, ReactNode } from "react"
import { createContext, useContext, useMemo, useState } from "react"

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
  const [view, setView] = useState<View>(initialView)
  const value = useMemo<ActiveView>(() => ({ view, setView }), [view])
  return <ViewContext.Provider value={value}>{children}</ViewContext.Provider>
}

export function useActiveView(): ActiveView {
  const value = useContext(ViewContext)
  if (value === null) throw new Error("useActiveView must be used inside <ViewProvider>")
  return value
}
