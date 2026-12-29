import { ChevronDown, ChevronRight, SquarePen } from "lucide-react"
import type { JSX } from "react"

import { ClientAvatar } from "@/clients/client-avatar"
import { MISSING_CLIENT } from "@/clients/client-choice"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

import type { ConversationGroup, ConversationStatus } from "./conversation"
import type { ConversationMenuActions } from "./conversation-menu"
import { ConversationRow } from "./conversation-row"
import { SidebarIconButton } from "./sidebar-icon-button"
import { STATUS, StatusIcon } from "./status"

const ALERTS: readonly ConversationStatus[] = ["input", "working"]

export interface ConversationListProps {
  readonly groups: readonly ConversationGroup[]
  readonly folded: readonly string[]
  readonly activeId: string | null
  readonly onSelect: (id: string) => void
  readonly onFold: (groupId: string, folded: boolean) => void
  readonly onNewChat: (clientId: string) => void
  readonly menu?: ConversationMenuActions
}

function GroupHeader({
  group: { id, section, client, conversations },
  folded,
  onNewChat,
}: {
  readonly group: ConversationGroup
  readonly folded: boolean
  readonly onNewChat: (clientId: string) => void
}): JSX.Element {
  const Chevron = folded ? ChevronRight : ChevronDown
  const alerts = folded
    ? ALERTS.filter(
        (alert) => alert !== section && conversations.some(({ status }) => status === alert),
      )
    : []
  return (
    <div className="group/header relative">
      <CollapsibleTrigger
        title={client.name}
        className="flex h-9 w-full items-center gap-2 rounded-lg px-3 touch:h-11 text-left outline-none hover:bg-surface-card focus-visible:ring-2 focus-visible:ring-ring"
      >
        {section === undefined ? (
          <ClientAvatar client={client} className="size-5" />
        ) : (
          <span className="flex size-5 shrink-0 items-center justify-center">
            <StatusIcon status="working" />
          </span>
        )}
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{client.name}</span>
        {alerts.map((status) => (
          <span key={status} className="shrink-0">
            <StatusIcon status={status} />
            <span className="sr-only">{STATUS[status].label}</span>
          </span>
        ))}
        <Chevron
          strokeWidth={2}
          aria-hidden="true"
          className="ml-auto box-content size-4 shrink-0 pl-8 text-(--ink-250)"
        />
      </CollapsibleTrigger>
      {section !== undefined || id === MISSING_CLIENT ? null : (
        <SidebarIconButton
          label={`Nuevo chat: ${client.name}`}
          onClick={() => onNewChat(id)}
          className="absolute top-0.5 right-8 touch:top-1.5 opacity-0 group-focus-within/header:opacity-100 group-hover/header:opacity-100 touch:opacity-100"
        >
          <SquarePen strokeWidth={1.8} aria-hidden="true" />
        </SidebarIconButton>
      )}
    </div>
  )
}

function ClientBranch({
  first,
  last,
}: {
  readonly first: boolean
  readonly last: boolean
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-slot-name="client-branch"
      className={cn(
        "pointer-events-none absolute -top-(--branch-reach) bottom-0 left-5.5 w-2 text-white opacity-20",
        first ? "[--branch-reach:8px] touch:[--branch-reach:12px]" : "[--branch-reach:4px]",
      )}
    >
      {last ? null : (
        <span
          data-slot-name="client-branch-line"
          className="absolute inset-y-0 left-0 border-l border-current"
        />
      )}
      <span className="absolute top-0 left-0 h-[calc(var(--branch-reach)+var(--list-pad)+10px)] w-full rounded-bl border-b border-l border-current" />
    </span>
  )
}

export function ConversationList({
  groups,
  folded,
  activeId,
  onSelect,
  onFold,
  onNewChat,
  menu,
}: ConversationListProps): JSX.Element {
  return (
    <ScrollArea
      className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!"
      data-slot-name="conversation-list"
    >
      <ul aria-label="Chats" className="m-0 flex list-none flex-col gap-3 px-2 pt-1 pb-3">
        {groups.map((group) => {
          const flat = group.section === "all"
          const nested = group.section === undefined
          const isFolded = !flat && folded.includes(group.id)
          return (
            <li key={group.id}>
              <Collapsible open={!isFolded} onOpenChange={(open) => onFold(group.id, !open)}>
                {flat ? null : (
                  <GroupHeader group={group} folded={isFolded} onNewChat={onNewChat} />
                )}
                <CollapsibleContent>
                  <ul
                    aria-label={`Chats: ${group.client.name}`}
                    className="m-0 flex list-none flex-col gap-1 p-0"
                  >
                    {group.conversations.map((conversation, index) => (
                      <li key={conversation.id} className={nested ? "relative pl-7.5" : undefined}>
                        {nested ? (
                          <ClientBranch
                            first={index === 0}
                            last={index === group.conversations.length - 1}
                          />
                        ) : null}
                        <ConversationRow
                          conversation={conversation}
                          selected={conversation.id === activeId}
                          nested={nested}
                          onSelect={onSelect}
                          menu={menu}
                        />
                      </li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            </li>
          )
        })}
      </ul>
    </ScrollArea>
  )
}
