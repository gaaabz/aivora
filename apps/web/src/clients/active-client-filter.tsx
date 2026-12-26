import { X } from "lucide-react"
import type { JSX } from "react"

import { useNewChat } from "@/chat/new-chat-context"
import { Button } from "@/components/ui/button"

import { ALL_CLIENTS, clientFilterLabel } from "./client-choice"
import { useClients } from "./clients-context"

export function ActiveClientFilter(): JSX.Element | null {
  const { filter, setFilter } = useNewChat()
  const label = clientFilterLabel(filter, useClients())
  if (filter === ALL_CLIENTS) return null
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Quitar el filtro de cliente: ${label}`}
      title="Ver todos los clientes"
      onClick={() => setFilter(ALL_CLIENTS)}
      className="min-w-0 max-w-60 shrink rounded-full font-normal"
      data-slot-name="active-client-filter"
    >
      <span className="truncate">{label}</span>
      <X aria-hidden="true" className="size-4 text-(--ink-250)" />
    </Button>
  )
}
