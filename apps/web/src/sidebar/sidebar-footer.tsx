import type { JSX } from "react"

import { Separator } from "@/components/ui/separator"

import { UpdateButton } from "../updates/update-button"
import type { Conversation, ConversationStatus } from "./conversation"

const SUMMARY_ORDER: readonly { readonly status: ConversationStatus; readonly label: string }[] = [
  { status: "working", label: "trabajando" },
  { status: "input", label: "te pregunta" },
  { status: "waiting", label: "en espera" },
]

export function summarizeStatuses(conversations: readonly Conversation[]): string {
  return SUMMARY_ORDER.map(({ status, label }) => ({
    label,
    count: conversations.filter((conversation) => conversation.status === status).length,
  }))
    .filter(({ count }) => count > 0)
    .map(({ count, label }) => `${count} ${label}`)
    .join(" · ")
}

export interface SidebarFooterProps {
  readonly conversations: readonly Conversation[]
}

export function SidebarFooter({ conversations }: SidebarFooterProps): JSX.Element {
  const summary = summarizeStatuses(conversations)
  return (
    <div className="flex flex-none flex-col" data-slot-name="sidebar-footer">
      <Separator />
      <div className="flex items-center gap-2 h-12 px-3 text-xs text-(--ink-250)">
        {summary === "" ? null : (
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-[#60A5FA]" />
        )}
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <UpdateButton />
      </div>
    </div>
  )
}
