import { type JSX, type ReactNode, useState } from "react"

import { ContentView } from "@/calendario/content-view"
import { BrowserPanel } from "@/chat/browser-panel"
import { ChatHeader } from "@/chat/chat-header"
import { Composer } from "@/chat/composer"
import { currentPlatform } from "@/chat/dispatch-mode"
import { EmptyState } from "@/chat/empty-state"
import { LiveChatProvider, useLiveChat } from "@/chat/live-chat"
import { LotePanel } from "@/chat/lote-panel"
import { Messages } from "@/chat/messages"
import { NewChatProvider, useNewChat, useStartChat } from "@/chat/new-chat-context"
import { LiveSessionList } from "@/chat/sidebar-sessions"
import { Separator } from "@/components/ui/separator"
import { LibraryView } from "@/graficas/library-view"
import { CommandPalette, usePalette } from "@/palette/command-palette"
import { PublicationPanel } from "@/publications/publication-panel"
import { usePublications } from "@/publications/publications-context"
import { ClientFilter } from "@/sidebar/client-filter"
import { FoldedGroupsProvider } from "@/sidebar/folded-groups"
import { TasksView } from "@/tasks/tasks-view"

import { BrowserProvider } from "./browser-context"
import { ConversationProvider, useActiveConversation } from "./conversation-context"
import { NavRail } from "./nav-rail"
import { SidebarHeader } from "./sidebar-header"
import { Titlebar } from "./titlebar"
import { useActiveView } from "./view-context"

function Sidebar({ onSearch }: { readonly onSearch: () => void }): JSX.Element {
  const startChat = useStartChat()
  return (
    <aside
      className="flex shrink-0 flex-col bg-surface-sidebar"
      style={{ width: "var(--layout-sidebar)" }}
      data-slot-name="sidebar"
    >
      <SidebarHeader onSearch={onSearch} onNewChat={startChat} platform={currentPlatform()}>
        <ClientFilter />
      </SidebarHeader>
      <LiveSessionList />
    </aside>
  )
}

function ChatColumn(): JSX.Element {
  return (
    <div className="flex w-full min-h-0 flex-1 flex-col" data-slot-name="chat-column">
      <EmptyState />
      <Messages />
      <div className="mx-auto w-full max-w-(--layout-chat) shrink-0">
        <Composer />
      </div>
    </div>
  )
}

export function conversationClientId(
  thread: { readonly clientId?: string } | undefined,
  picked: { readonly id: string } | null,
): string | undefined {
  return thread === undefined ? picked?.id : thread.clientId
}

function ConversationBrowser({
  initialOpen,
  children,
}: {
  readonly initialOpen: boolean
  readonly children: ReactNode
}): JSX.Element {
  const { activeConversationId } = useActiveConversation()
  const { threads } = useLiveChat()
  const { client } = useNewChat()
  const { shown } = usePublications()
  const thread = threads?.find((candidate) => candidate.id === activeConversationId)
  return (
    <BrowserProvider
      initialOpen={initialOpen}
      clientId={conversationClientId(thread, client)}
      held={shown !== undefined}
    >
      {children}
    </BrowserProvider>
  )
}

export interface AppLayoutProps {
  readonly initialConversationId?: string | null
  readonly initialBrowserOpen?: boolean
}

export function AppLayout({
  initialConversationId,
  initialBrowserOpen,
}: AppLayoutProps): JSX.Element {
  const { view, setView } = useActiveView()
  const [openPieceId, setOpenPieceId] = useState<string>()
  const isChat = view === "chat"
  const { shown } = usePublications()
  const palette = usePalette()

  return (
    <ConversationProvider
      {...(initialConversationId === undefined ? {} : { initialConversationId })}
    >
      <NewChatProvider>
        <FoldedGroupsProvider>
          <div
            className="flex h-full min-w-[960px] flex-col overflow-hidden bg-background text-foreground"
            data-view={view}
          >
            <Titlebar />
            <LiveChatProvider>
              <ConversationBrowser initialOpen={initialBrowserOpen ?? false}>
                <div className="flex min-h-0 flex-1" data-slot-name="workspace">
                  <NavRail />
                  <Separator orientation="vertical" />
                  <PublicationPanel />
                  {isChat || (view !== "contenido" && shown === undefined) ? (
                    <>
                      <Sidebar onSearch={palette.show} />
                      <Separator orientation="vertical" />
                    </>
                  ) : null}
                  <main
                    className="relative flex min-h-0 min-w-0 flex-1 flex-col"
                    data-slot-name="main"
                  >
                    {isChat ? (
                      <>
                        <ChatHeader />
                        <ChatColumn />
                      </>
                    ) : view === "contenido" ? (
                      <ContentView
                        {...(openPieceId === undefined ? {} : { initialSelectedId: openPieceId })}
                        onSelectEvent={(id) => {
                          if (id === null) setOpenPieceId(undefined)
                        }}
                      />
                    ) : view === "graficas" ? (
                      <LibraryView
                        onOpenPiece={(id) => {
                          setOpenPieceId(id)
                          setView("contenido")
                        }}
                      />
                    ) : (
                      <TasksView />
                    )}
                  </main>
                  {isChat && shown === undefined ? <BrowserPanel /> : null}
                  {isChat ? <LotePanel /> : null}
                </div>
                <CommandPalette open={palette.open} onOpenChange={palette.setOpen} />
              </ConversationBrowser>
            </LiveChatProvider>
          </div>
        </FoldedGroupsProvider>
      </NewChatProvider>
    </ConversationProvider>
  )
}
