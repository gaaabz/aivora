import { Globe, IdCard, PanelRight, Plus } from "lucide-react"
import type { JSX } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useBrowser } from "@/layout/browser-context"
import { useActiveConversation } from "@/layout/conversation-context"
import { SidebarTrigger } from "@/layout/sidebar-sheet"
import { isRemote } from "@/remote/only-on-computer"

import { useLiveChat } from "./live-chat"
import { useLote } from "./lote-context"
import { useStartChat } from "./new-chat-context"

export interface ClientCardToggle {
  readonly open: boolean
  readonly fits: boolean
  readonly onToggle: () => void
}

export interface ChatHeaderViewProps {
  readonly title: string | null
  readonly client: { readonly name: string; readonly color: string } | null
  readonly browserOpen: boolean
  readonly browserMessage?: string
  readonly panelOpen: boolean
  readonly clientCard?: ClientCardToggle
  readonly onNewConversation: () => void
  readonly onToggleBrowser: (() => void) | null
  readonly onTogglePanel: () => void
}

const TOGGLE_CLASS =
  "touch-target size-8 min-w-0 shrink-0 rounded-[7px] p-0 text-(--ink-250) hover:bg-surface-hover hover:text-(--ink-250) data-[state=on]:bg-surface-selected data-[state=on]:text-foreground data-[state=on]:hover:bg-surface-hover"

function Hint({
  label,
  children,
}: {
  readonly label: string
  readonly children: JSX.Element
}): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function ChatHeaderView({
  title,
  client,
  browserOpen,
  browserMessage,
  panelOpen,
  clientCard,
  onNewConversation,
  onToggleBrowser,
  onTogglePanel,
}: ChatHeaderViewProps): JSX.Element {
  return (
    <TooltipProvider>
      <header
        className="flex shrink-0 items-center gap-3 overflow-hidden border-b border-line-subtle pr-4 pl-6 phone:gap-2 phone:px-2"
        style={{ height: "var(--layout-header)" }}
        data-slot-name="chat-header"
      >
        <SidebarTrigger />
        {title === null ? null : (
          <span
            className="min-w-0 truncate text-sm font-medium whitespace-nowrap"
            data-slot-name="chat-title"
          >
            {title}
          </span>
        )}
        {client === null ? null : (
          <Badge
            variant="secondary"
            className="h-6 shrink-0 gap-2 rounded-md bg-surface-card px-2 text-xs font-normal text-(--ink-200)"
            data-slot-name="chat-client"
          >
            <span
              aria-hidden="true"
              className="size-2 rounded-full"
              style={{ background: client.color }}
            />
            {client.name}
          </Badge>
        )}
        <div className="flex-1" />
        <Hint label="Nuevo chat">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Nuevo chat"
            className="size-8 shrink-0 rounded-[7px] border-line-2 bg-transparent text-(--ink-150) hover:bg-surface-card hover:text-(--ink-150)"
            onClick={onNewConversation}
          >
            <Plus strokeWidth={2} aria-hidden="true" className="size-4" />
          </Button>
        </Hint>
        {clientCard === undefined ? null : (
          <Hint
            label={
              clientCard.fits ? "Datos del cliente" : "No hay espacio para los datos del cliente"
            }
          >
            <Toggle
              aria-label="Datos del cliente"
              aria-disabled={!clientCard.fits}
              className={`${TOGGLE_CLASS} aria-disabled:opacity-50`}
              pressed={clientCard.open && clientCard.fits}
              onPressedChange={() => {
                if (clientCard.fits) clientCard.onToggle()
              }}
            >
              <IdCard strokeWidth={1.8} aria-hidden="true" className="size-4" />
            </Toggle>
          </Hint>
        )}
        {onToggleBrowser === null ? null : (
          <Hint label={browserMessage ?? "Navegador"}>
            <Toggle
              aria-label="Navegador"
              className={TOGGLE_CLASS}
              pressed={browserOpen}
              onPressedChange={onToggleBrowser}
            >
              <Globe strokeWidth={1.8} aria-hidden="true" className="size-4" />
            </Toggle>
          </Hint>
        )}
        <Hint label="Barra lateral">
          <Toggle
            aria-label="Barra lateral"
            className={TOGGLE_CLASS}
            pressed={panelOpen}
            onPressedChange={onTogglePanel}
          >
            <PanelRight strokeWidth={1.8} aria-hidden="true" className="size-4" />
          </Toggle>
        </Hint>
      </header>
    </TooltipProvider>
  )
}

export function ChatHeader({ clientCard }: Pick<ChatHeaderViewProps, "clientCard">): JSX.Element {
  const { activeConversationId } = useActiveConversation()
  const { threads } = useLiveChat()
  const thread = threads?.find((candidate) => candidate.id === activeConversationId)
  const browser = useBrowser()
  const lote = useLote()
  const startChat = useStartChat()

  return (
    <ChatHeaderView
      title={thread?.title ?? null}
      client={null}
      browserOpen={browser.state.open}
      {...(browser.state.message === null ? {} : { browserMessage: browser.state.message })}
      panelOpen={lote.state.open}
      {...(clientCard === undefined ? {} : { clientCard })}
      onNewConversation={startChat}
      onToggleBrowser={isRemote() ? null : browser.toggle}
      onTogglePanel={lote.toggle}
    />
  )
}
