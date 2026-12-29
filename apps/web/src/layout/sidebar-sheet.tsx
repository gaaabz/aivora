import { PanelLeft } from "lucide-react"
import { createContext, type JSX, type ReactNode, useContext, useState } from "react"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"

import { type ActiveConversation, useActiveConversation } from "./conversation-context"
import { useActiveView } from "./view-context"
import type { View } from "./views"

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
  const { view } = useActiveView()
  const [opened, setOpened] = useState<{
    readonly conversation: ActiveConversation
    readonly view: View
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
            className="w-[calc(100vw-12px)] max-w-none flex-row gap-0 bg-surface-sidebar pt-[env(safe-area-inset-top)] pb-(--safe-bottom) pl-[env(safe-area-inset-left)] sm:max-w-none"
          >
            <SheetTitle className="sr-only">Chats y secciones</SheetTitle>
            {content}
          </SheetContent>
        </Sheet>
      ) : null}
    </ShowSidebarContext.Provider>
  )
}
