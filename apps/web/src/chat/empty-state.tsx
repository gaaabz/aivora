import type { Client } from "@aivora/contracts"
import { ChevronDown } from "lucide-react"
import type { JSX, ReactNode } from "react"

import { BrandButton } from "@/clients/brand/brand-dialog"
import { NO_CLIENT, NO_CLIENT_LABEL } from "@/clients/client-choice"
import { ClientPicker } from "@/clients/client-picker"
import { useClients } from "@/clients/clients-context"
import { ClientsNotice } from "@/clients/clients-notice"
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { cn } from "@/lib/utils"

import {
  focusComposer,
  NEW_THREAD_KEY,
  SUGGESTIONS,
  suggestionHandler,
  useNewChat,
} from "./new-chat-context"

export interface EmptyStateViewProps {
  readonly client: Client | null
  readonly notice?: ReactNode
  readonly clients: readonly Client[]
  readonly suggestions: readonly string[]
  readonly onPickClient: (id: string) => void
  readonly onCreateClient: () => void
  readonly onSuggestion: (text: string) => void
}

export function EmptyStateView({
  client,
  notice,
  clients,
  suggestions,
  onPickClient,
  onCreateClient,
  onSuggestion,
}: EmptyStateViewProps): JSX.Element {
  return (
    <div
      className="mx-auto flex w-full max-w-[calc(var(--layout-chat)+var(--chat-inset-end,0px))] flex-1 flex-col items-center justify-center gap-6 pr-[calc(24px+var(--chat-inset-end,0px))] pl-6 pt-10 pb-[120px] phone:min-h-0 phone:justify-center-safe phone:overflow-y-auto phone:px-3 phone:py-6"
      data-slot-name="empty-state"
    >
      <h1 className="flex max-w-full flex-wrap items-center justify-center gap-x-3 text-center text-xl font-medium tracking-[-0.02em]">
        <span>{client === null ? "¿Qué creamos hoy?" : "¿Qué creamos para"}</span>
        <ClientPicker
          align="center"
          title="Cliente del chat"
          clients={clients}
          selectedId={client?.id ?? NO_CLIENT}
          onPick={onPickClient}
          onCreate={onCreateClient}
          onPicked={focusComposer}
        >
          <Button
            type="button"
            variant="ghost"
            aria-label={`Cliente: ${client?.name ?? NO_CLIENT_LABEL}`}
            className={cn(
              "-my-1 h-auto max-w-full gap-2 rounded-[10px] py-1 pr-3 pl-2 text-xl font-medium tracking-[-0.02em] hover:bg-surface-card",
              client === null && "text-(--ink-200)",
            )}
            style={client === null ? undefined : { color: client.color }}
          >
            <span className="min-w-0 truncate">{client?.name ?? NO_CLIENT_LABEL}</span>
            <ChevronDown strokeWidth={2.2} aria-hidden="true" className="size-5" />
          </Button>
        </ClientPicker>
        {client === null ? null : <span>?</span>}
      </h1>
      {notice}
      <Suggestions className="w-full flex-wrap justify-center">
        {suggestions.map((text) => (
          <Suggestion
            key={text}
            suggestion={text}
            onClick={onSuggestion}
            className="h-8 border-line-2 px-3 text-sm font-normal text-(--ink-200) hover:bg-surface-card hover:text-foreground"
          />
        ))}
      </Suggestions>
    </div>
  )
}

export function EmptyState(): JSX.Element | null {
  const { activeConversationId } = useActiveConversation()
  const { client, pickClient, draftOf, taskOf, setDraft: setThreadDraft } = useNewChat()
  const state = useClients()
  const setDraft = (text: string): void => setThreadDraft(NEW_THREAD_KEY, text, null)
  const createClient = (): void => {
    focusComposer()
    state.openForm(undefined, (created) => pickClient(created.id))
  }
  const task = taskOf(NEW_THREAD_KEY)
  if (activeConversationId !== null) return null

  return (
    <EmptyStateView
      client={client}
      notice={
        <>
          {client === null ? null : <BrandButton client={client} />}
          <ClientsNotice {...state} openForm={createClient} />
          {task === undefined ? null : (
            <div role="status" className="flex items-center gap-2 text-xs text-(--ink-200)">
              <span>{`Al enviar el mensaje, esta conversación quedará enlazada a la tarea «${task.title}».`}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setDraft(draftOf(NEW_THREAD_KEY))}
              >
                Quitar enlace
              </Button>
            </div>
          )}
        </>
      }
      clients={state.clients}
      suggestions={SUGGESTIONS}
      onPickClient={pickClient}
      onCreateClient={createClient}
      onSuggestion={suggestionHandler(setDraft)}
    />
  )
}
