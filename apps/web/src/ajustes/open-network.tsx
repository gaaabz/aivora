import { useEffect } from "react"

import { useNewChat } from "@/chat/new-chat-context"
import { useBrowser } from "@/layout/browser-context"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"

export interface NetworkTarget {
  readonly clientId: string
  readonly url: string
}

export function OpenNetwork({
  target,
  onOpened,
}: {
  readonly target: NetworkTarget
  readonly onOpened: () => void
}): null {
  const { pickClient } = useNewChat()
  const { setActiveConversationId } = useActiveConversation()
  const { setView } = useActiveView()
  const { clientId, state, setDraft, go } = useBrowser()

  useEffect(() => {
    setView("chat")
    if (clientId === target.clientId) return
    pickClient(target.clientId)
    setActiveConversationId(null)
  }, [clientId, target, pickClient, setActiveConversationId, setView])

  useEffect(() => {
    if (clientId !== target.clientId) return
    if (state.draft !== target.url) {
      setDraft(target.url)
      return
    }
    go()
    onOpened()
  })

  return null
}
