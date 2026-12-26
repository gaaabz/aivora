import type { JSX, ReactNode } from "react"
import { createContext, useCallback, useContext, useMemo, useState } from "react"

export const DEFAULT_CONVERSATION_ID = "t1"

export interface ActiveConversation {
  readonly activeConversationId: string | null
  readonly setActiveConversationId: (id: string | null) => void
  readonly focusRunId: string | null
  readonly openConversationAt: (id: string, runId: string | null) => void
}

const ConversationContext = createContext<ActiveConversation | null>(null)

export interface ConversationProviderProps {
  readonly initialConversationId?: string | null
  readonly children?: ReactNode
}

export function ConversationProvider({
  initialConversationId = DEFAULT_CONVERSATION_ID,
  children,
}: ConversationProviderProps): JSX.Element {
  const [active, setActive] = useState<{
    readonly id: string | null
    readonly runId: string | null
  }>({ id: initialConversationId, runId: null })
  const setActiveConversationId = useCallback(
    (id: string | null) => setActive({ id, runId: null }),
    [],
  )
  const openConversationAt = useCallback(
    (id: string, runId: string | null) => setActive({ id, runId }),
    [],
  )
  const value = useMemo<ActiveConversation>(
    () => ({
      activeConversationId: active.id,
      setActiveConversationId,
      focusRunId: active.runId,
      openConversationAt,
    }),
    [active, setActiveConversationId, openConversationAt],
  )
  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>
}

export function useActiveConversation(): ActiveConversation {
  const value = useContext(ConversationContext)
  if (value === null) {
    throw new Error("useActiveConversation must be used inside <ConversationProvider>")
  }
  return value
}
