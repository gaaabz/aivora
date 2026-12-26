import { isEditableStatus, type Lote, type Piece } from "@aivora/contracts"
import type { JSX } from "react"

import { useLiveChat } from "@/chat/live-chat"
import { useLote } from "@/chat/lote-context"
import { useStartChat } from "@/chat/new-chat-context"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import { useLotes } from "@/lotes/lotes-context"

import { CalendarView, type CalendarViewProps } from "./calendar-view"

export function askableThread(
  { status, loteId }: Piece,
  lotes: readonly Lote[],
  threads: readonly { readonly id: string }[] | undefined,
): string | undefined {
  const threadId = lotes.find(({ id }) => id === loteId)?.threadId
  if (threadId === undefined || !isEditableStatus(status)) return undefined
  return threads === undefined || threads.some(({ id }) => id === threadId) ? threadId : undefined
}

export function ContentView(props: Omit<CalendarViewProps, "askAgent" | "onNewChat">): JSX.Element {
  const { lotes } = useLotes()
  const { threads } = useLiveChat()
  const { open } = useLote()
  const { setActiveConversationId } = useActiveConversation()
  const { setView } = useActiveView()
  const startChat = useStartChat()
  return (
    <CalendarView
      {...props}
      onNewChat={startChat}
      askAgent={(piece) => {
        const threadId = askableThread(piece, lotes, threads)
        if (threadId === undefined) return undefined
        return () => {
          setActiveConversationId(threadId)
          open(piece.id)
          setView("chat")
        }
      }}
    />
  )
}
