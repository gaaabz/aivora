import { ListFilter } from "lucide-react"
import type { JSX } from "react"

import { useNewChat } from "@/chat/new-chat-context"
import { ALL_CLIENTS, clientFilterLabel } from "@/clients/client-choice"
import { ClientPicker } from "@/clients/client-picker"
import { useClients } from "@/clients/clients-context"

import { SidebarIconButton } from "./sidebar-icon-button"

export function ClientFilter(): JSX.Element {
  const { filter, setFilter } = useNewChat()
  const directory = useClients()
  const active = filter !== ALL_CLIENTS
  return (
    <ClientPicker
      withAll
      title="Filtrar por cliente"
      clients={directory.clients}
      selectedId={filter}
      onPick={setFilter}
    >
      <SidebarIconButton
        label={`Filtrar por cliente: ${clientFilterLabel(filter, directory)}`}
        className={active ? "relative bg-surface-selected text-foreground" : ""}
      >
        <ListFilter strokeWidth={1.8} aria-hidden="true" />
        {active ? (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 size-2 rounded-full bg-brand"
          />
        ) : null}
      </SidebarIconButton>
    </ClientPicker>
  )
}
