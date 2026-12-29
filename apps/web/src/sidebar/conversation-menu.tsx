import { Archive, Ellipsis, Trash2 } from "lucide-react"
import type { JSX } from "react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import type { Conversation } from "./conversation"

export interface ConversationMenuActions {
  readonly confirmArchive: boolean
  readonly onArchive: (conversation: Conversation) => void
  readonly onDelete: (conversation: Conversation) => void
}

export function isBusy({ status }: Pick<Conversation, "status">): boolean {
  return status === "working" || status === "input"
}

export function ConversationMenu({
  conversation,
  actions: { confirmArchive, onArchive, onDelete },
  open,
  onOpenChange,
}: {
  readonly conversation: Conversation
  readonly actions: ConversationMenuActions
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}): JSX.Element {
  const [asked, setAsked] = useState(false)
  const busy = isBusy(conversation)
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setAsked(false)
        onOpenChange(next)
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Opciones: ${conversation.title}`}
          className="absolute top-1 right-2 rounded-md text-(--ink-200) opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-surface-hover hover:text-foreground data-[state=open]:opacity-100 touch:opacity-100"
        >
          <Ellipsis strokeWidth={1.8} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem
          disabled={busy}
          onSelect={(event) => {
            if (confirmArchive && !asked) {
              event.preventDefault()
              setAsked(true)
              return
            }
            onArchive(conversation)
          }}
        >
          <Archive strokeWidth={1.8} aria-hidden="true" />
          {asked ? "Pulsa otra vez para archivar" : "Archivar"}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={busy}
          variant="destructive"
          onSelect={() => onDelete(conversation)}
        >
          <Trash2 strokeWidth={1.8} aria-hidden="true" />
          Eliminar
        </DropdownMenuItem>
        {busy ? (
          <p className="m-0 max-w-52 px-2 py-1 text-xs text-(--ink-250)">
            Espera a que el agente termine o detenlo.
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
