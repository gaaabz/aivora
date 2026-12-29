import type { JSX } from "react"
import { useEffect, useMemo, useState } from "react"
import { ALL_CLIENTS } from "@/clients/client-choice"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import { usePreferences } from "@/settings/preferences"
import { useConversationActions } from "@/sidebar/conversation-actions"
import { ConversationList } from "@/sidebar/conversation-list"
import { DeleteConversationDialog, type DeleteTarget } from "@/sidebar/delete-conversation-dialog"
import { useFoldedGroups } from "@/sidebar/folded-groups"
import { SidebarFooter } from "@/sidebar/sidebar-footer"

import { useLiveChat } from "./live-chat"
import { useNewChat, useStartClientChat } from "./new-chat-context"
import { conversationGroupsOf } from "./sidebar-sessions-model"

export function LiveSessionList(): JSX.Element {
  const chat = useLiveChat()
  const { clients } = useClients()
  const { filter, setFilter } = useNewChat()
  const { activeConversationId, setActiveConversationId } = useActiveConversation()
  const { view, setView } = useActiveView()
  const { folded, setFolded, revealId, reveal } = useFoldedGroups()
  const startClientChat = useStartClientChat()
  const layout = usePreferences()
  const { run, error } = useConversationActions()
  const [target, setTarget] = useState<DeleteTarget | null>(null)
  const remove = (id: string): void => void run({ kind: "delete", id })
  const live = chat.source.kind === "live"
  const groups = useMemo(
    () =>
      live ? conversationGroupsOf(chat.threads ?? [], clients, filter, Date.now(), layout) : [],
    [live, chat.threads, clients, filter, layout],
  )
  const conversations = groups.flatMap((group) => group.conversations)
  const revealGroupId = groups.find((group) =>
    group.conversations.some(({ id }) => id === revealId),
  )?.id
  useEffect(() => {
    if (revealGroupId !== undefined) reveal(revealGroupId)
  }, [revealGroupId, reveal])
  const filtered = live && filter !== ALL_CLIENTS
  return (
    <>
      {conversations.length === 0 ? (
        <div
          className="flex min-h-0 flex-1 flex-col items-start gap-2 px-4 py-3"
          data-slot-name="sidebar-empty"
        >
          <p role="status" className="m-0 text-xs text-(--ink-200)">
            {filtered
              ? "No hay chats con este filtro."
              : live
                ? "Aún no hay chats."
                : chat.asking
                  ? "Cargando chats…"
                  : "Sin sesiones en ejecución"}
          </p>
          {filtered ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setFilter(ALL_CLIENTS)}
            >
              Ver todos
            </Button>
          ) : null}
        </div>
      ) : (
        <ConversationList
          groups={groups}
          folded={folded}
          activeId={view === "chat" ? activeConversationId : null}
          onSelect={(id) => {
            setActiveConversationId(id)
            setView("chat")
          }}
          onFold={setFolded}
          onNewChat={startClientChat}
          menu={{
            confirmArchive: layout.confirmArchive,
            onArchive: ({ id }) => void run({ kind: "archive", id }),
            onDelete: ({ id, title }) =>
              layout.confirmDelete ? setTarget({ id, title }) : remove(id),
          }}
        />
      )}
      {error === null ? null : (
        <p role="alert" className="m-0 px-4 py-2 text-xs text-danger">
          {error}
        </p>
      )}
      <DeleteConversationDialog
        target={target}
        onClose={() => setTarget(null)}
        onConfirm={remove}
      />
      <SidebarFooter conversations={conversations} />
    </>
  )
}
