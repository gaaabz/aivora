import { ArrowRight, MessageCircle, SquarePen } from "lucide-react"
import type { JSX } from "react"
import { useCallback, useEffect, useState } from "react"

import { composerPickHandler } from "@/chat/composer"
import { useLiveChat } from "@/chat/live-chat"
import { useNewChat, useStartChat } from "@/chat/new-chat-context"
import { ClientAvatar } from "@/clients/client-avatar"
import { useClients } from "@/clients/clients-context"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"

import {
  filterPalette,
  handlePaletteShortcut,
  type PaletteItem,
  type PaletteSources,
  selectPaletteItem,
} from "./palette-model"

export interface PaletteBodyProps {
  readonly initialQuery?: string
  readonly sources?: PaletteSources
  readonly onSelect: (item: PaletteItem) => void
}

function PaletteRow({ item }: { readonly item: PaletteItem }): JSX.Element {
  return (
    <>
      {item.kind === "client" ? (
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-xs font-semibold"
          style={{ background: item.tint, color: item.color }}
        >
          {item.initials}
        </span>
      ) : item.kind === "conversation" && item.client !== undefined ? (
        <ClientAvatar client={item.client} className="size-5 shrink-0" />
      ) : (
        <span className="flex w-5 shrink-0 justify-center text-(--ink-200)">
          {item.kind === "action" ? (
            <SquarePen strokeWidth={1.8} aria-hidden="true" className="size-4" />
          ) : item.kind === "conversation" ? (
            <MessageCircle strokeWidth={1.8} aria-hidden="true" className="size-4" />
          ) : (
            <ArrowRight strokeWidth={1.8} aria-hidden="true" className="size-4" />
          )}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{item.label}</span>
      <span className="text-xs whitespace-nowrap text-(--ink-250)">{item.hint}</span>
    </>
  )
}

export function PaletteBody({
  initialQuery = "",
  sources,
  onSelect,
}: PaletteBodyProps): JSX.Element {
  const [query, setQuery] = useState(initialQuery)
  const groups = filterPalette(query, sources)

  return (
    <>
      <div className="relative">
        <CommandInput
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder="Busca un cliente, una conversación o una sección…"
          className="h-11 py-0 pr-10 text-sm text-foreground placeholder:text-(--ink-250)"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 rounded-sm border border-line-2 bg-surface-control px-1 py-1 font-mono text-xs text-(--ink-250) touch:hidden">
          Esc
        </kbd>
      </div>
      <CommandList className="max-h-none min-h-0 flex-1 p-2">
        {groups.length === 0 ? (
          <CommandEmpty className="py-8 text-center text-sm text-(--ink-250)">
            Sin resultados.
          </CommandEmpty>
        ) : null}
        {groups.map((group) => (
          <CommandGroup
            key={group.id}
            heading={group.label}
            className="p-0 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-(--ink-250)!"
          >
            {group.items.map((item) => (
              <CommandItem
                key={item.key}
                value={item.key}
                onSelect={() => onSelect(item)}
                className="h-9 gap-3 rounded-md px-3 py-0 data-[selected=true]:bg-surface-selected"
              >
                <PaletteRow item={item} />
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <div className="flex flex-none items-center gap-4 border-t border-line-1 px-4 py-2 text-xs text-(--ink-250) touch:hidden">
        <span>↑↓ navegar</span>
        <span>↵ abrir</span>
        <span>Esc cerrar</span>
      </div>
    </>
  )
}

export interface PaletteState {
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  readonly show: () => void
}

export function usePalette(): PaletteState {
  const [open, setOpen] = useState(false)
  const show = useCallback(() => setOpen(true), [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void =>
      handlePaletteShortcut(event, () => setOpen((current) => !current))
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return { open, setOpen, show }
}

export interface CommandPaletteProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps): JSX.Element {
  const { setView } = useActiveView()
  const { setActiveConversationId } = useActiveConversation()
  const newChat = useNewChat()
  const startChat = useStartChat()
  const { clients } = useClients()
  const { threads } = useLiveChat()
  const pickClient = composerPickHandler({
    pickClient: newChat.pickClient,
    setActiveConversationId,
  })

  const onSelect = (item: PaletteItem): void => {
    selectPaletteItem(item, { setView, setActiveConversationId, pickClient, startChat })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[14vh] max-h-[min(460px,70vh)] translate-y-0 gap-0 overflow-hidden rounded-2xl border-line-3 bg-popover p-0 shadow-[0_24px_60px_rgba(0,0,0,0.55)] sm:max-w-[560px]"
      >
        <DialogTitle className="sr-only">Paleta de comandos</DialogTitle>
        <DialogDescription className="sr-only">
          Busca un cliente o una conversación, o navega a una sección
        </DialogDescription>
        <Command
          shouldFilter={false}
          className="max-h-[min(460px,70vh)] rounded-none bg-transparent **:data-[slot=command-input-wrapper]:h-12 **:data-[slot=command-input-wrapper]:gap-3 **:data-[slot=command-input-wrapper]:px-4"
        >
          <PaletteBody
            sources={{
              clients,
              ...(threads === undefined
                ? {}
                : { threads: threads.filter(({ archivedAt }) => archivedAt === undefined) }),
            }}
            onSelect={onSelect}
          />
        </Command>
      </DialogContent>
    </Dialog>
  )
}
