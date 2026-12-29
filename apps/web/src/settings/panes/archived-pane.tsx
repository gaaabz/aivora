import type { JSX } from "react"
import { useState } from "react"

import { useLiveChat } from "@/chat/live-chat"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { useConversationActions } from "@/sidebar/conversation-actions"
import { DeleteConversationDialog, type DeleteTarget } from "@/sidebar/delete-conversation-dialog"

import { usePreferences } from "../preferences"
import { SettingsCard, SettingsRow, SettingsSection } from "./settings-section"

export function ArchivedPane(): JSX.Element {
  const { threads = [] } = useLiveChat()
  const { clients } = useClients()
  const { confirmDelete } = usePreferences()
  const { run, error } = useConversationActions()
  const [target, setTarget] = useState<DeleteTarget | null>(null)
  const archived = threads
    .filter(({ archivedAt }) => archivedAt !== undefined)
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""))
  const remove = (id: string): void => void run({ kind: "delete", id })
  return (
    <SettingsSection title="Conversaciones archivadas">
      {error === null ? null : (
        <p role="alert" className="m-0 text-sm text-danger">
          {error}
        </p>
      )}
      {archived.length === 0 ? (
        <p className="m-0 text-sm text-(--ink-250)">
          No hay conversaciones archivadas. Archívalas desde el menú de cada fila de la barra
          lateral.
        </p>
      ) : (
        <SettingsCard>
          {archived.map(({ id, title, clientId }, index) => (
            <SettingsRow
              key={id}
              title={title}
              desc={clients.find((client) => client.id === clientId)?.name ?? "Sin cliente"}
              first={index === 0}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Recuperar: ${title}`}
                onClick={() => void run({ kind: "restore", id })}
              >
                Recuperar
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Eliminar: ${title}`}
                className="text-danger hover:text-danger"
                onClick={() => (confirmDelete ? setTarget({ id, title }) : remove(id))}
              >
                Eliminar
              </Button>
            </SettingsRow>
          ))}
        </SettingsCard>
      )}
      <DeleteConversationDialog
        target={target}
        onClose={() => setTarget(null)}
        onConfirm={remove}
      />
    </SettingsSection>
  )
}
