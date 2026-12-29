import { type JSX, type ReactNode, useEffect, useState } from "react"

import { ContentView } from "@/calendar/content-view"
import { BrowserPanel } from "@/chat/browser-panel"
import { ChatArea } from "@/chat/client-card/chat-area"
import { Composer } from "@/chat/composer"
import { currentPlatform } from "@/chat/dispatch-mode"
import { EmptyState } from "@/chat/empty-state"
import { LiveChatProvider, useLiveChat } from "@/chat/live-chat"
import { LotePanel } from "@/chat/lote-panel"
import { Messages } from "@/chat/messages"
import { NewChatProvider, useNewChat, useStartChat } from "@/chat/new-chat-context"
import { LiveSessionList } from "@/chat/sidebar-sessions"
import { Separator } from "@/components/ui/separator"
import { usePhone } from "@/lib/use-media"
import { LibraryView } from "@/library/library-view"
import { CommandPalette, usePalette } from "@/palette/command-palette"
import { PublicationPanel } from "@/publications/publication-panel"
import { usePublications } from "@/publications/publications-context"
import { ConnectionNotice } from "@/remote/connection-notice"
import { ClientFilter } from "@/sidebar/client-filter"
import { FoldedGroupsProvider } from "@/sidebar/folded-groups"
import { TasksView } from "@/tasks/tasks-view"

import { BrowserProvider } from "./browser-context"
import { ConversationProvider, useActiveConversation } from "./conversation-context"
import { NavRail } from "./nav-rail"
import { SidebarHeader } from "./sidebar-header"
import { SidebarSheet, SidebarTrigger } from "./sidebar-sheet"
import { Titlebar } from "./titlebar"
import { useActiveView } from "./view-context"
import { VIEWS, type View } from "./views"

function Sidebar({ onSearch }: { readonly onSearch: () => void }): JSX.Element {
  const startChat = useStartChat()
  return (
    <aside
      className="flex w-(--layout-sidebar) shrink-0 flex-col bg-surface-sidebar phone:w-auto phone:min-w-0 phone:flex-1"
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
      <div className="mx-auto w-full max-w-[calc(var(--layout-chat)+var(--chat-inset-end,0px))] shrink-0 pr-(--chat-inset-end)">
        <Composer />
      </div>
    </div>
  )
}

function PhoneView({
  view,
  children,
}: {
  readonly view: View
  readonly children: ReactNode
}): JSX.Element {
  return (
    <>
      <header className="flex h-(--layout-header) shrink-0 items-center gap-2 border-b border-line-subtle px-2">
        <SidebarTrigger />
        <h1 className="m-0 text-sm font-medium">{VIEWS.find(({ id }) => id === view)?.label}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-x-auto">
        <div className="flex h-full min-w-[600px] flex-col">{children}</div>
      </div>
    </>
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
  const [openTaskId, setOpenTaskId] = useState<string>()
  useEffect(() => {
    if (view !== "tasks") setOpenTaskId(undefined)
  }, [view])
  const isChat = view === "chat"
  const { shown } = usePublications()
  const palette = usePalette()
  const phone = usePhone()
  const rail = (
    <>
      <NavRail />
      <Separator orientation="vertical" />
    </>
  )
  const page =
    view === "content" ? (
      <ContentView
        {...(openPieceId === undefined ? {} : { initialSelectedId: openPieceId })}
        onSelectEvent={(id) => {
          if (id === null) setOpenPieceId(undefined)
        }}
      />
    ) : view === "library" ? (
      <LibraryView
        onOpenPiece={(id) => {
          setOpenPieceId(id)
          setView("content")
        }}
      />
    ) : (
      <TasksView initialSelectedId={openTaskId} />
    )

  return (
    <ConversationProvider
      {...(initialConversationId === undefined ? {} : { initialConversationId })}
    >
      <NewChatProvider>
        <FoldedGroupsProvider>
          <div
            className="flex h-full min-w-[960px] flex-col remote:min-w-0 overflow-hidden bg-background text-foreground"
            data-view={view}
          >
            <Titlebar />
            <ConnectionNotice />
            <LiveChatProvider>
              <ConversationBrowser initialOpen={initialBrowserOpen ?? false}>
                <SidebarSheet
                  phone={phone}
                  content={
                    <>
                      {rail}
                      <Sidebar onSearch={palette.show} />
                    </>
                  }
                >
                  <div className="flex min-h-0 flex-1 phone:relative" data-slot-name="workspace">
                    {phone ? null : rail}
                    <PublicationPanel />
                    {!phone && (isChat || (view !== "content" && shown === undefined)) ? (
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
                        <ChatArea
                          onOpenPiece={(id) => {
                            setOpenPieceId(id)
                            setView("content")
                          }}
                          onOpenTask={(id) => {
                            setOpenTaskId(id)
                            setView("tasks")
                          }}
                        >
                          <ChatColumn />
                        </ChatArea>
                      ) : phone ? (
                        <PhoneView view={view}>{page}</PhoneView>
                      ) : (
                        page
                      )}
                    </main>
                    {isChat && shown === undefined ? <BrowserPanel /> : null}
                    {isChat ? <LotePanel /> : null}
                  </div>
                </SidebarSheet>
                <CommandPalette open={palette.open} onOpenChange={palette.setOpen} />
              </ConversationBrowser>
            </LiveChatProvider>
          </div>
        </FoldedGroupsProvider>
      </NewChatProvider>
    </ConversationProvider>
  )
}
