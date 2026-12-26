import type { JSX, ReactNode } from "react"
import { createContext, useContext } from "react"

import { INITIAL_PANEL } from "@/browser/panel"
import { type BrowserPanel, useBrowserPanel } from "@/chat/browser-toggle"

const noop = (): void => undefined

const BrowserContext = createContext<BrowserPanel>({
  embedded: true,
  state: INITIAL_PANEL,
  toggle: noop,
  close: noop,
  setDraft: noop,
  go: noop,
  reload: noop,
  external: noop,
})

export interface BrowserProviderProps {
  readonly initialOpen?: boolean
  readonly clientId?: string | undefined
  readonly held?: boolean
  readonly children?: ReactNode
}

export function BrowserProvider({
  initialOpen = false,
  clientId,
  held = false,
  children,
}: BrowserProviderProps): JSX.Element {
  const panel = useBrowserPanel(initialOpen, clientId, held)
  return <BrowserContext.Provider value={panel}>{children}</BrowserContext.Provider>
}

export function useBrowser(): BrowserPanel {
  return useContext(BrowserContext)
}
