import { isSessionThreadId } from "@aivora/contracts"
import type { JSX, ReactNode } from "react"
import { createContext, useCallback, useContext, useMemo, useState } from "react"

import { browserStorage } from "@/chat/model-picker"
import { useActiveConversation } from "@/layout/conversation-context"

const FOLDED_KEY = "aivora.sidebar-folded-clients"

export function readFoldedGroups(storage: Storage | undefined): readonly string[] {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(FOLDED_KEY) ?? "[]")
    return Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

export function saveFoldedGroups(storage: Storage | undefined, folded: readonly string[]): void {
  try {
    storage?.setItem(FOLDED_KEY, JSON.stringify(folded))
  } catch {}
}

export function withFold(
  folded: readonly string[],
  id: string,
  isFolded: boolean,
): readonly string[] {
  if (folded.includes(id) === isFolded) return folded
  return isFolded ? [...folded, id] : folded.filter((other) => other !== id)
}

export function chatToReveal(previousId: string | null, openedId: string | null): string | null {
  return previousId === null || isSessionThreadId(previousId) ? openedId : null
}

export interface FoldedGroups {
  readonly folded: readonly string[]
  readonly setFolded: (id: string, isFolded: boolean) => void
  readonly revealId: string | null
  readonly reveal: (groupId: string) => void
}

const FoldedGroupsContext = createContext<FoldedGroups | null>(null)

export function FoldedGroupsProvider({ children }: { readonly children?: ReactNode }): JSX.Element {
  const [folded, setFoldedIds] = useState(() => readFoldedGroups(browserStorage()))
  const conversation = useActiveConversation()
  const [opened, setOpened] = useState(conversation)
  const [revealId, setRevealId] = useState<string | null>(null)
  if (opened !== conversation) {
    setOpened(conversation)
    setRevealId(chatToReveal(opened.activeConversationId, conversation.activeConversationId))
  }
  const setFolded = useCallback(
    (id: string, isFolded: boolean) => {
      const next = withFold(folded, id, isFolded)
      setFoldedIds(next)
      saveFoldedGroups(browserStorage(), next)
    },
    [folded],
  )
  const value = useMemo<FoldedGroups>(
    () => ({
      folded,
      setFolded,
      revealId,
      reveal: (groupId) => {
        setFolded(groupId, false)
        setRevealId(null)
      },
    }),
    [folded, setFolded, revealId],
  )
  return <FoldedGroupsContext.Provider value={value}>{children}</FoldedGroupsContext.Provider>
}

export function useFoldedGroups(): FoldedGroups {
  const value = useContext(FoldedGroupsContext)
  if (value === null) throw new Error("useFoldedGroups must be used inside <FoldedGroupsProvider>")
  return value
}
