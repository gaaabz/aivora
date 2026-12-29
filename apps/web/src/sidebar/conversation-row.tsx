import type { JSX } from "react"
import { useState } from "react"

import { cn } from "@/lib/utils"

import type { Conversation } from "./conversation"
import { ConversationMenu, type ConversationMenuActions } from "./conversation-menu"
import { ProviderStack } from "./provider-stack"
import { STATUS, StatusIcon } from "./status"

export interface ConversationRowProps {
  readonly conversation: Conversation
  readonly selected: boolean
  readonly nested: boolean
  readonly onSelect: (id: string) => void
  readonly menu?: ConversationMenuActions | undefined
}

export function ConversationRow({
  conversation,
  selected,
  nested,
  onSelect,
  menu,
}: ConversationRowProps): JSX.Element {
  const { status } = conversation
  const [menuOpen, setMenuOpen] = useState(false)
  const row = (
    <button
      type="button"
      title={conversation.title}
      aria-current={selected ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      onClick={() => onSelect(conversation.id)}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg py-(--list-pad) pr-3 text-left outline-none hover:bg-surface-card focus-visible:ring-2 focus-visible:ring-ring",
        nested ? "pl-2.5" : "pl-10",
        selected &&
          "relative bg-brand-tint before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-brand hover:bg-brand-tint",
      )}
    >
      <span className="flex w-full items-center gap-2">
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            selected ? "text-white" : "text-(--ink-150)",
          )}
        >
          {conversation.title}
        </span>
        <span
          className={cn(
            "shrink-0 text-xs whitespace-nowrap text-(--ink-250)",
            menu !== undefined &&
              "group-focus-within/row:opacity-0 group-hover/row:opacity-0 touch:mr-8 touch:opacity-100",
            menuOpen && "opacity-0",
          )}
        >
          {conversation.time}
        </span>
      </span>
      <span className="flex w-full items-center gap-2 text-xs text-(--ink-200)">
        <StatusIcon status={status} />
        <span className={cn("shrink-0", STATUS[status].textClass)}>{STATUS[status].label}</span>
        {conversation.clientName === undefined ? null : (
          <span className="min-w-0 truncate">{conversation.clientName}</span>
        )}
        <ProviderStack providers={conversation.providers} />
      </span>
    </button>
  )
  if (menu === undefined) return row
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right click repeats the visible menu button
    <div
      className="group/row relative"
      onContextMenu={(event) => {
        event.preventDefault()
        setMenuOpen(true)
      }}
    >
      {row}
      <ConversationMenu
        conversation={conversation}
        actions={menu}
        open={menuOpen}
        onOpenChange={setMenuOpen}
      />
    </div>
  )
}
