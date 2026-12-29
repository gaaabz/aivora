import type { Client } from "@aivora/contracts"
import {
  type CSSProperties,
  type JSX,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { passesClientFilter } from "@/clients/client-choice"
import { useClients } from "@/clients/clients-context"
import { useBrowser } from "@/layout/browser-context"
import { useActiveConversation } from "@/layout/conversation-context"
import { usePhone } from "@/lib/use-media"
import { preferences, usePreferences } from "@/settings/preferences"
import { SettingsDialog } from "@/settings/settings-dialog"

import { ChatHeader } from "../chat-header"
import { useLiveChat } from "../live-chat"
import { useNewChat } from "../new-chat-context"
import { ClientCard, type ClientCardProps } from "./client-card"
import { type ChatSpace, clientCardPlacement } from "./client-card-layout"

function useChatClient(): Client | undefined {
  const { clientId } = useBrowser()
  const { threads } = useLiveChat()
  const { activeConversationId } = useActiveConversation()
  const { clients } = useClients()
  if (activeConversationId !== null && threads === undefined) return undefined
  return clients.find(({ id }) => id === clientId)
}

export function ChatArea({
  onOpenPiece,
  onOpenTask,
  children,
}: Pick<ClientCardProps, "onOpenPiece" | "onOpenTask"> & {
  readonly children?: ReactNode
}): JSX.Element {
  const client = useChatClient()
  const { filter, setFilter } = useNewChat()
  const phone = usePhone()
  const { clientCard: open, chatWidth } = usePreferences()
  const ref = useRef<HTMLDivElement>(null)
  const [space, setSpace] = useState<ChatSpace | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the preference changes the width that the styles give to the chat
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    const measure = (): void =>
      setSpace({
        width: element.clientWidth,
        height: element.clientHeight,
        chatWidth: Number.parseFloat(getComputedStyle(element).getPropertyValue("--layout-chat")),
      })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [chatWidth])
  const placement = space === null ? null : clientCardPlacement(space)
  const shown = open && client !== undefined && !phone ? placement : null
  return (
    <SettingsDialog initialPane="routines">
      <ChatHeader
        {...(client === undefined || phone
          ? {}
          : {
              clientCard: {
                open,
                fits: placement !== null,
                onToggle: () => preferences.set({ clientCard: !open }),
              },
            })}
      />
      <div
        ref={ref}
        className="relative flex min-h-0 flex-1 flex-col"
        style={{ "--chat-inset-end": `${shown?.chatInsetEnd ?? 0}px` } as CSSProperties}
      >
        {client === undefined || shown === null ? null : (
          <ClientCard
            key={client.id}
            client={client}
            height={shown.height}
            onOpenPiece={onOpenPiece}
            onOpenTask={(id) => {
              if (!passesClientFilter(filter, client.id)) setFilter(client.id)
              onOpenTask(id)
            }}
          />
        )}
        {children}
      </div>
    </SettingsDialog>
  )
}
