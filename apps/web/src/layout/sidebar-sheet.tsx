import { PanelLeft, X } from "lucide-react"
import { createContext, type JSX, type ReactNode, useContext, useState } from "react"

import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet"

import { type ActiveConversation, useActiveConversation } from "./conversation-context"
import { type ActiveView, useActiveView } from "./view-context"

const ShowSidebarContext = createContext<(() => void) | undefined>(undefined)

export function SidebarTrigger(): JSX.Element | null {
  const show = useContext(ShowSidebarContext)
  if (show === undefined) return null
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Abrir chats y secciones"
      className="size-8 shrink-0 rounded-[7px] text-(--ink-150)"
      onClick={show}
    >
      <PanelLeft strokeWidth={1.8} aria-hidden="true" className="size-4" />
    </Button>
  )
}

export interface SidebarSheetProps {
  readonly phone: boolean
  readonly content: ReactNode
  readonly children: ReactNode
}

export function SidebarSheet({ phone, content, children }: SidebarSheetProps): JSX.Element {
  const conversation = useActiveConversation()
  const view = useActiveView()
  const [opened, setOpened] = useState<{
    readonly conversation: ActiveConversation
    readonly view: ActiveView
  }>()
  const open = phone && opened?.conversation === conversation && opened.view === view
  if (opened !== undefined && !open) setOpened(undefined)
  return (
    <ShowSidebarContext.Provider
      value={phone ? () => setOpened({ conversation, view }) : undefined}
    >
      {children}
      {phone ? (
        <Sheet open={open} onOpenChange={() => setOpened(undefined)}>
          <SheetContent
            side="left"
            showCloseButton={false}
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
            }}
            className="w-[calc(100vw-12px)] max-w-none gap-0 outline-none bg-surface-sidebar pt-[env(safe-area-inset-top)] pb-(--safe-bottom) pl-[env(safe-area-inset-left)] sm:max-w-none"
          >
            <header className="flex h-(--layout-header) shrink-0 items-center justify-between border-b border-line-subtle pr-2 pl-4">
              <SheetTitle className="text-sm font-medium">Chats y secciones</SheetTitle>
              <SheetClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Cerrar chats y secciones"
                  className="size-11 text-(--ink-150)"
                >
                  <X strokeWidth={1.8} aria-hidden="true" className="size-5" />
                </Button>
              </SheetClose>
            </header>
            <div className="flex min-h-0 flex-1">{content}</div>
          </SheetContent>
        </Sheet>
      ) : null}
    </ShowSidebarContext.Provider>
  )
}
