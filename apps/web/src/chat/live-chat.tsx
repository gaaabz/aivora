import { isSessionThreadId, type RunStatus } from "@aivora/contracts"
import {
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react"

import { useActiveConversation } from "@/layout/conversation-context"
import { useLotes } from "@/lotes/lotes-context"
import { ConversationNotices } from "@/sidebar/conversation-notices"
import { useTasks } from "@/tasks/tasks-context"

import { LiveBrandDialog } from "./live-brand"
import { lotesChangeKey } from "./live-lote-model"
import {
  type ChatSessionState,
  LISTENING,
  liveThreadId,
  sourceOf,
  useChatSession,
} from "./live-session"
import type { ProviderState } from "./provider-state"
import type { PromptTurn } from "./send"
import {
  type ControlBridge,
  createRespondToRequest,
  createSessionControl,
  readControlBridge,
} from "./session-control"
import type { RespondToRequest } from "./use-request-responder"
import {
  type QueuedRun,
  type SessionControl,
  type TurnSnapshot,
  type TurnSource,
  TurnSourceContext,
} from "./use-turn-controls"

export interface LiveChat extends ChatSessionState {
  readonly respond: RespondToRequest
}

const NO_BRIDGE_RESPOND: RespondToRequest = createRespondToRequest(undefined)

const WAITING_CHAT: LiveChat = {
  source: sourceOf(LISTENING),
  asking: true,
  provider: LISTENING.provider,
  respond: NO_BRIDGE_RESPOND,
}

export const LiveChatContext = createContext<LiveChat | null>(null)

export function useLiveChat(): LiveChat {
  return useContext(LiveChatContext) ?? WAITING_CHAT
}

const ACTIVE_RUN: ReadonlySet<RunStatus> = new Set(["preparing", "starting", "running", "waiting"])

function queuedMessage(
  state: ProviderState,
  runId: string,
): Pick<QueuedRun, "text" | "attachments"> {
  const item = state.items.find((entry) => entry.runId === runId && entry.type === "user_message")
  if (item?.type !== "user_message") return { text: "" }
  const { text, attachments } = item
  return { text, ...(attachments === undefined ? {} : { attachments }) }
}

export function userText(state: ProviderState, runId: string): string {
  return queuedMessage(state, runId).text
}

export function turnSnapshotOf(state: ProviderState): TurnSnapshot {
  const activeRunId =
    state.runOrder.findLast((runId) => {
      const run = state.runs[runId]
      return run !== undefined && ACTIVE_RUN.has(run.status)
    }) ?? null
  const queue: QueuedRun[] = state.runOrder
    .filter((runId) => state.runs[runId]?.status === "queued")
    .map((runId, index) => ({ runId, ...queuedMessage(state, runId), position: index + 1 }))
  return {
    state,
    activeRunId,
    supportsSteer: state.provider?.id === "codex",
    queue,
    queueHeld: false,
  }
}

export function liveTurnSource(
  chat: ChatSessionState,
  control: SessionControl | undefined,
  setTurn?: (turn: PromptTurn | undefined) => void,
  threadId?: string,
): TurnSource | null {
  if (control === undefined || chat.source.kind !== "live") return null
  const thread = chat.threads?.find((candidate) => candidate.id === threadId)
  const snapshot = {
    ...turnSnapshotOf(chat.provider),
    backgroundWork: thread?.backgroundWork === true,
  }
  return setTurn === undefined ? { control, snapshot } : { control, snapshot, setTurn }
}

export interface LiveWiring {
  readonly control: SessionControl | undefined
  readonly respond: RespondToRequest
}

export function liveWiring(
  bridge: ControlBridge | undefined,
  currentTurn: () => PromptTurn | undefined,
  threadId?: string,
): LiveWiring {
  return {
    control: bridge === undefined ? undefined : createSessionControl(bridge, currentTurn, threadId),
    respond: createRespondToRequest(bridge, threadId),
  }
}

export function openingThreadId(
  activeConversationId: string | null,
  chat: Pick<ChatSessionState, "source" | "asking" | "threads">,
): string | null {
  const waiting = chat.source.kind === "live" ? chat.threads === undefined : chat.asking
  if (waiting || activeConversationId === null || isSessionThreadId(activeConversationId)) {
    return activeConversationId
  }
  return chat.threads?.find(({ archivedAt }) => archivedAt === undefined)?.id ?? null
}

export function LiveChatProvider({ children }: { readonly children: ReactNode }): JSX.Element {
  const { activeConversationId, setActiveConversationId } = useActiveConversation()
  const threadId = liveThreadId(activeConversationId)
  const session = useChatSession(threadId)
  const { reload } = useLotes()
  const { reload: reloadTasks } = useTasks()
  const changeKey =
    session.source.kind === "live"
      ? lotesChangeKey(threadId, session.provider, session.threads)
      : ""
  useEffect(() => {
    if (changeKey === "") return
    void reload()
    void reloadTasks()
  }, [changeKey, reload, reloadTasks])
  const openingId = openingThreadId(activeConversationId, session)
  useEffect(() => {
    if (openingId !== activeConversationId) setActiveConversationId(openingId)
  }, [openingId, activeConversationId, setActiveConversationId])
  const turnRef = useRef<PromptTurn | undefined>(undefined)
  const wiring = useMemo(
    () =>
      liveWiring(
        readControlBridge(typeof window === "undefined" ? undefined : window.aivora),
        () => turnRef.current,
        threadId,
      ),
    [threadId],
  )
  const chat = useMemo<LiveChat>(() => ({ ...session, respond: wiring.respond }), [session, wiring])
  const turn = useMemo(
    () =>
      liveTurnSource(
        session,
        wiring.control,
        (next) => {
          turnRef.current = next
        },
        threadId,
      ),
    [session, wiring, threadId],
  )
  return (
    <LiveChatContext.Provider value={chat}>
      <TurnSourceContext.Provider value={turn}>
        {children}
        <LiveBrandDialog />
        <ConversationNotices threads={session.threads} />
      </TurnSourceContext.Provider>
    </LiveChatContext.Provider>
  )
}
