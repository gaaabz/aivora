import { ChevronRight, Plus } from "lucide-react"
import type { JSX } from "react"

import { BrandButton } from "@/clients/brand/brand-dialog"
import { ClientAvatar } from "@/clients/client-avatar"
import { unfinishedSections, useClientWorks } from "@/clients/client-drafts"
import { ClientSettings } from "@/clients/client-settings"
import { useClients } from "@/clients/clients-context"
import { ClientsNotice } from "@/clients/clients-notice"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { ClientTarget } from "../settings-nav"

export interface ClientsPaneProps {
  readonly client: ClientTarget | null
  readonly onClient: (target: ClientTarget | null) => void
}

export function ClientsPane({ client: target, onClient }: ClientsPaneProps): JSX.Element {
  const state = useClients()
  const { clients, openForm } = state
  const works = useClientWorks()
  const chosen = clients.find(({ id }) => id === target?.clientId)
  if (target !== null && chosen !== undefined) {
    return (
      <ClientSettings
        key={chosen.id}
        client={chosen}
        section={target.section}
        onSection={(section) => onClient({ clientId: chosen.id, section })}
      />
    )
  }
  const openClient = (clientId: string): void => onClient({ clientId, section: "general" })
  const create = (): void => openForm(undefined, ({ id }) => openClient(id))
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Clientes</h2>
        <span className="text-(--ink-250)">
          Cada cliente tiene su marca, sus notas y su carpeta.
        </span>
      </div>
      {clients.length === 0 ? null : (
        <ul aria-label="Clientes" className="rounded-xl border border-white/7 bg-[#121214]">
          {clients.map((client, index) => (
            <li
              key={client.id}
              className={cn("flex items-center gap-2 pr-3", index > 0 && "border-t border-white/5")}
            >
              <button
                type="button"
                aria-label={`Editar ${client.name}`}
                onClick={() => openClient(client.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl px-4 py-3 text-left outline-none hover:bg-[#161618] focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ClientAvatar client={client} className="size-8" />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate font-medium">{client.name}</span>
                  <span className="truncate font-mono text-xs text-(--ink-250)">
                    {client.folder ?? "Sin carpeta"}
                  </span>
                  {unfinishedSections(works.get(client.id)).size === 0 ? null : (
                    <span className="text-xs text-[#FCD34D]">A medio editar</span>
                  )}
                </span>
                <ChevronRight
                  strokeWidth={2}
                  aria-hidden="true"
                  className="size-4 text-(--ink-250)"
                />
              </button>
              <BrandButton client={client} />
            </li>
          ))}
        </ul>
      )}
      <ClientsNotice {...state} openForm={create} />
      {clients.length === 0 ? null : (
        <Button
          type="button"
          variant="outline"
          onClick={create}
          className="h-8 self-start rounded-lg border-white/9 bg-transparent px-3 font-normal text-[#D4D4D8]"
        >
          <Plus strokeWidth={2} aria-hidden="true" className="size-4" />
          Añadir cliente
        </Button>
      )}
    </>
  )
}
