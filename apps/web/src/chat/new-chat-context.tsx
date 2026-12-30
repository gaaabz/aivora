import type { Client, PromptReference, Task } from "@aivora/contracts"
import type { JSX, ReactNode } from "react"
import { createContext, useContext, useMemo, useState } from "react"

import { ALL_CLIENTS, NO_CLIENT } from "@/clients/client-choice"
import { useClients } from "@/clients/clients-context"
import type { ClientsState } from "@/clients/clients-store"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import type { View } from "@/layout/views"

import type { UserChatMessage } from "./messages-model"
import { browserStorage } from "./model-picker"

export const SUGGESTIONS: readonly string[] = [
  "Plan de contenido de la semana",
  "3 posts para Instagram",
  "Resumen del cliente",
  "Ideas para reels",
]

export function suggestionHandler(setDraft: (text: string) => void): (text: string) => void {
  return (text) => setDraft(text)
}

const FILTER_KEY = "aivora.sidebar-client-filter"

export function readClientFilter(storage: Storage | undefined): string {
  try {
    return storage?.getItem(FILTER_KEY) || ALL_CLIENTS
  } catch {
    return ALL_CLIENTS
  }
}

export function saveClientFilter(storage: Storage | undefined, filter: string): void {
  try {
    storage?.setItem(FILTER_KEY, filter)
  } catch {}
}

export function knownFilter(filter: string, { status, clients }: ClientsState): string {
  return filter === NO_CLIENT ||
    status !== "ready" ||
    clients.some((client) => client.id === filter)
    ? filter
    : ALL_CLIENTS
}

function filterClient(filter: string): string {
  return filter === ALL_CLIENTS ? NO_CLIENT : filter
}

export type LocalMessages = Readonly<Record<string, readonly UserChatMessage[]>>

export function withLocalMessage(
  messages: LocalMessages,
  threadId: string,
  text: string,
): LocalMessages {
  const current = messages[threadId] ?? []
  const message: UserChatMessage = {
    kind: "user",
    id: `local-${threadId}-${String(current.length)}`,
    text,
    attachments: [],
  }
  return { ...messages, [threadId]: [...current, message] }
}

export const NEW_THREAD_KEY = "new"

export type DraftTask = Pick<Task, "id" | "title" | "clientId">

interface ThreadDraft {
  readonly text: string
  readonly task?: DraftTask | undefined
  readonly references?: readonly PromptReference[] | undefined
}

export type ThreadDrafts = Readonly<Record<string, ThreadDraft>>

export function withoutTask(drafts: ThreadDrafts): ThreadDrafts {
  const draft = drafts[NEW_THREAD_KEY]
  if (draft?.task === undefined) return drafts
  const { task: _, ...rest } = draft
  return { ...drafts, [NEW_THREAD_KEY]: rest }
}

export function draftClient(
  task: DraftTask | undefined,
  clients: readonly Client[],
  pickedId: string,
): Client | null {
  if (task !== undefined) return clients.find((client) => client.id === task.clientId) ?? null
  return clients.find((client) => client.id === pickedId) ?? null
}

export interface NewChat {
  readonly draftOf: (thread: string) => string
  readonly taskOf: (thread: string) => DraftTask | undefined
  readonly referencesOf: (thread: string) => readonly PromptReference[]
  readonly setDraft: (
    thread: string,
    text: string,
    task?: DraftTask | null,
    references?: readonly PromptReference[],
  ) => void
  readonly pickClient: (id: string) => void
  readonly filter: string
  readonly setFilter: (filter: string) => void
  readonly client: Client | null
  readonly localMessages: LocalMessages
  readonly appendLocalMessage: (threadId: string, text: string) => void
  readonly sendingAt: (thread: string) => string | undefined
  readonly markSending: (thread: string, sending: boolean) => void
}

const NO_REFERENCES: readonly PromptReference[] = []

const NewChatContext = createContext<NewChat | null>(null)

export interface NewChatProviderProps {
  readonly initialDraft?: string
  readonly children?: ReactNode
}

export function NewChatProvider({
  initialDraft = "",
  children,
}: NewChatProviderProps): JSX.Element {
  const [drafts, setDrafts] = useState<ThreadDrafts>({})
  const clientsState = useClients()
  const [storedFilter, setStoredFilter] = useState(() => readClientFilter(browserStorage()))
  const [clientId, setClientId] = useState(() => filterClient(storedFilter))
  const [localMessages, setLocalMessages] = useState<LocalMessages>({})
  const [sends, setSends] = useState<Readonly<Record<string, string | undefined>>>({})
  const value = useMemo<NewChat>(
    () => ({
      draftOf: (thread) => drafts[thread]?.text ?? initialDraft,
      taskOf: (thread) => drafts[thread]?.task,
      referencesOf: (thread) => drafts[thread]?.references ?? NO_REFERENCES,
      setDraft: (thread, text, task, references) =>
        setDrafts((previous) => ({
          ...previous,
          [thread]: {
            text,
            task: task === undefined ? previous[thread]?.task : (task ?? undefined),
            references: references ?? previous[thread]?.references,
          },
        })),
      pickClient: (id) => {
        setClientId(id)
        setDrafts((previous) => withoutTask(previous))
      },
      client: draftClient(drafts[NEW_THREAD_KEY]?.task, clientsState.clients, clientId),
      filter: knownFilter(storedFilter, clientsState),
      setFilter: (filter) => {
        setStoredFilter(filter)
        saveClientFilter(browserStorage(), filter)
        if ((drafts[NEW_THREAD_KEY]?.text ?? initialDraft) === "") {
          setClientId(filterClient(filter))
        }
      },
      localMessages,
      appendLocalMessage: (threadId, text) =>
        setLocalMessages((previous) => withLocalMessage(previous, threadId, text)),
      sendingAt: (thread) => sends[thread],
      markSending: (thread, sending) =>
        setSends((previous) =>
          (previous[thread] !== undefined) === sending
            ? previous
            : { ...previous, [thread]: sending ? new Date().toISOString() : undefined },
        ),
    }),
    [drafts, initialDraft, clientsState, clientId, storedFilter, localMessages, sends],
  )
  return <NewChatContext.Provider value={value}>{children}</NewChatContext.Provider>
}

export function useNewChat(): NewChat {
  const value = useContext(NewChatContext)
  if (value === null) throw new Error("useNewChat must be used inside <NewChatProvider>")
  return value
}

export function focusComposer(): void {
  document
    .querySelector<HTMLTextAreaElement>('[data-slot-name="composer"]:not([hidden]) textarea')
    ?.focus()
}

export interface StartChatActions {
  readonly filter: string
  readonly linked: boolean
  readonly pickClient: (id: string) => void
  readonly setActiveConversationId: (id: string | null) => void
  readonly setView: (view: View) => void
}

export function startChat({
  filter,
  linked,
  pickClient,
  setActiveConversationId,
  setView,
}: StartChatActions): void {
  if (filter !== ALL_CLIENTS && !linked) pickClient(filter)
  setActiveConversationId(null)
  setView("chat")
}

function useOpenNewChat(): (filter: string, linked: boolean) => void {
  const { pickClient } = useNewChat()
  const { setActiveConversationId } = useActiveConversation()
  const { setView } = useActiveView()
  return (filter, linked) => {
    startChat({ filter, linked, pickClient, setActiveConversationId, setView })
    requestAnimationFrame(focusComposer)
  }
}

export function useStartChat(): () => void {
  const { filter, taskOf } = useNewChat()
  const open = useOpenNewChat()
  return () => open(filter, taskOf(NEW_THREAD_KEY) !== undefined)
}

export function useStartClientChat(): (clientId: string) => void {
  const open = useOpenNewChat()
  return (clientId) => open(clientId, false)
}
