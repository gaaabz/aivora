import { useReducedMotion } from "motion/react"
import type { ComponentProps, JSX } from "react"
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react"
import { useStickToBottomContext } from "use-stick-to-bottom"

import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation"
import { Loader } from "@/components/ai-elements/loader"
import {
  Message,
  MessageAttachments,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message"
import { Shimmer } from "@/components/ai-elements/shimmer"
import { useActiveConversation } from "@/layout/conversation-context"
import { cn } from "@/lib/utils"
import { useThreadLotes } from "@/lotes/thread-lotes"

import { AttachmentThread, AttachmentTile } from "./attachment-tile"
import { type PendingHandoff, resolvePendingHandoff } from "./handoff-model"
import { HandoffRow } from "./handoff-row"
import { withBrandRow } from "./live-brand"
import { useLiveChat } from "./live-chat"
import { withLoteRows } from "./live-lote-model"
import { withRecreationRows } from "./live-recreation"
import { liveThreadId } from "./live-session"
import { withVideoRows } from "./live-video"
import {
  type AgentChatMessage,
  type ChatMessage,
  type TypingChatMessage,
  USER_BUBBLE,
  type UserChatMessage,
} from "./messages-model"
import type { ProviderRow } from "./model/rows"
import { modelSelectionStore, resolveSelection } from "./model-picker"
import { useNewChat } from "./new-chat-context"
import { activeRun, projectProviderRows } from "./provider-rows"
import { useProviders } from "./providers"
import { rowOfRun, TaskPoint } from "./task-point"
import { ProviderTimeline } from "./timeline/provider-timeline"
import type { RespondToRequest } from "./use-request-responder"
import { WorkSteps } from "./work-steps"
import { WorkingRow } from "./working-row"

const CONTENT_COLUMN =
  "mx-auto max-w-[calc(var(--layout-chat)+var(--chat-inset-end,0px)-2*var(--app-scrollbar-width))] pr-[calc(24px+var(--chat-inset-end,0px)-var(--app-scrollbar-width))] pl-[calc(24px-var(--app-scrollbar-width))] pt-8 pb-6 phone:px-3"

const SCROLL_BUTTON = "left-[calc((100%-var(--chat-inset-end,0px))/2)]"

const INSTANT_SPRING = { damping: 0, stiffness: 1000, mass: 1 }

function UserEntry({ message }: { readonly message: UserChatMessage }): JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      {message.attachments.length > 0 ? (
        <MessageAttachments className="max-w-[78%] justify-end gap-2">
          {message.attachments.map((name, index) => (
            <AttachmentTile key={`${String(index)}:${name}`} name={name} />
          ))}
        </MessageAttachments>
      ) : null}
      <Message from="user" className="max-w-[78%]">
        <MessageContent className={USER_BUBBLE}>{message.text}</MessageContent>
      </Message>
    </div>
  )
}

function AgentEntry({ message }: { readonly message: AgentChatMessage }): JSX.Element {
  return (
    <Message from="assistant" className="max-w-full gap-3">
      <WorkSteps message={message} />
      {message.text !== "" ? (
        <MessageContent className="w-full text-sm leading-relaxed text-(--ink-150) text-pretty">
          <MessageResponse className="space-y-3">{message.text}</MessageResponse>
        </MessageContent>
      ) : null}
    </Message>
  )
}

function TypingEntry({ message }: { readonly message: TypingChatMessage }): JSX.Element {
  return (
    <div className="flex items-center gap-2 text-sm text-(--ink-250)" data-slot-name="typing">
      <Loader size={14} />
      <Shimmer as="span">{message.text}</Shimmer>
    </div>
  )
}

function Entry({ message }: { readonly message: ChatMessage }): JSX.Element {
  switch (message.kind) {
    case "user":
      return <UserEntry message={message} />
    case "agent":
      return <AgentEntry message={message} />
    case "typing":
      return <TypingEntry message={message} />
  }
}

export interface MessageListViewProps {
  readonly messages: readonly ChatMessage[]
}

export function MessageListView({ messages }: MessageListViewProps): JSX.Element {
  return (
    <Conversation className="min-h-0 flex-1" data-slot-name="messages">
      <ConversationContent className={cn(CONTENT_COLUMN, "gap-6")}>
        {messages.map((message) => (
          <Entry key={message.id} message={message} />
        ))}
      </ConversationContent>
      <ConversationScrollButton className={SCROLL_BUTTON} />
    </Conversation>
  )
}

function KeepBottom({ lastUserId }: { readonly lastUserId: string | undefined }): null {
  const { scrollRef, contentRef, scrollToBottom, stopScroll, state } = useStickToBottomContext()
  const following = useRef(true)
  const sent = useRef(lastUserId)
  useLayoutEffect(() => {
    following.current = state.isAtBottom
  })
  useEffect(() => {
    const previous = sent.current
    sent.current = lastUserId
    if (previous === undefined || previous === lastUserId) return
    following.current = true
    void scrollToBottom()
  }, [lastUserId, scrollToBottom])
  useEffect(() => {
    const viewport = scrollRef.current
    const content = contentRef.current
    if (viewport === null || content === null) return
    const observer = new ResizeObserver((entries) => {
      if (!following.current) {
        if (state.isAtBottom && state.scrollDifference > 1) stopScroll()
        return
      }
      if (!state.isAtBottom || !entries.some(({ target }) => target === viewport)) return
      if (state.resizeDifference === 0) {
        state.resizeDifference = 1
        requestAnimationFrame(() =>
          setTimeout(() => {
            if (state.resizeDifference === 1) state.resizeDifference = 0
          }, 1),
        )
      }
      state.scrollTop = state.targetScrollTop
    })
    observer.observe(viewport)
    observer.observe(content)
    return () => observer.disconnect()
  }, [scrollRef, contentRef, stopScroll, state])
  return null
}

function LiveTimeline(props: ComponentProps<typeof ProviderTimeline>): JSX.Element {
  const { scrollRef, stopScroll, state } = useStickToBottomContext()
  const readsTurn = (): boolean => {
    const viewport = scrollRef.current
    const header = viewport?.querySelector('[role="timer"]')
    if (state.isAtBottom || !viewport || !header) return false
    return header.getBoundingClientRect().top < viewport.getBoundingClientRect().bottom
  }
  return (
    <ProviderTimeline {...props} marker={<TaskPoint />} onFold={stopScroll} readsTurn={readsTurn} />
  )
}

export interface LiveMessagesViewProps {
  readonly rows: readonly ProviderRow[]
  readonly respond: RespondToRequest
  readonly pending?: PendingHandoff | null
  readonly markedRowId?: string | undefined
  readonly workingSince?: string | null
}

export function LiveMessagesView({
  rows,
  respond,
  pending,
  markedRowId,
  workingSince: since = null,
}: LiveMessagesViewProps): JSX.Element {
  const reduced = useReducedMotion() === true
  return (
    <Conversation
      className="min-h-0 flex-1"
      data-slot-name="messages"
      {...(reduced ? INSTANT_SPRING : {})}
    >
      <ConversationContent className={cn(CONTENT_COLUMN, "gap-3")}>
        <LiveTimeline rows={rows} respond={respond} markedRowId={markedRowId} />
        {pending === undefined || pending === null ? null : (
          <div className="mt-8">
            <HandoffRow
              label="Traspaso de contexto pendiente"
              from={pending.from}
              to={pending.to}
            />
          </div>
        )}
        {since === null ? null : <WorkingRow since={since} />}
      </ConversationContent>
      <KeepBottom lastUserId={rows.findLast(({ kind }) => kind === "provider-user")?.id} />
      <ConversationScrollButton className={SCROLL_BUTTON} />
    </Conversation>
  )
}

export function Messages(): JSX.Element | null {
  const { activeConversationId, focusRunId } = useActiveConversation()
  const { source, asking, provider, threads, respond } = useLiveChat()
  const { lotes } = useThreadLotes(liveThreadId(activeConversationId))
  const { localMessages, sendingAt } = useNewChat()
  const { providers } = useProviders()
  useSyncExternalStore(
    modelSelectionStore.subscribe,
    modelSelectionStore.getSnapshot,
    modelSelectionStore.getSnapshot,
  )
  if (activeConversationId === null) return null
  if (source.kind === "live") {
    const draft = resolveSelection(
      modelSelectionStore.forThread(activeConversationId),
      providers,
      modelSelectionStore.owns(activeConversationId),
    )
    const pending =
      draft === null
        ? null
        : resolvePendingHandoff({
            items: provider.items,
            runs: provider.runs,
            runOrder: provider.runOrder,
            draft,
            providers,
          })
    const rows = projectProviderRows(provider, providers)
    const clientId = threads?.find(({ id }) => id === activeConversationId)?.clientId
    return (
      <AttachmentThread value={liveThreadId(activeConversationId)}>
        <LiveMessagesView
          key={activeConversationId}
          rows={withBrandRow(
            withRecreationRows(
              withVideoRows(withLoteRows(rows, provider.items, lotes), provider.items, clientId),
              provider.items,
              clientId,
            ),
            provider.items,
            clientId,
          )}
          respond={respond}
          pending={pending}
          markedRowId={rowOfRun(rows, provider.items, focusRunId)}
          workingSince={
            activeRun(provider) === undefined ? (sendingAt(activeConversationId) ?? null) : null
          }
        />
      </AttachmentThread>
    )
  }

  if (asking) {
    return (
      <div
        role="status"
        data-slot-name="chat-loading"
        className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground"
      >
        Cargando chats…
      </div>
    )
  }

  return <MessageListView messages={localMessages[activeConversationId] ?? []} />
}
