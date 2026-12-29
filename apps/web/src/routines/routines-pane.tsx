import type { Routine, RoutineCommand } from "@aivora/contracts"
import type { JSX } from "react"
import { useCallback, useEffect, useState } from "react"
import { promptTurn } from "@/chat/composer"
import { useLiveChat } from "@/chat/live-chat"
import { findProviderModel, modelSelectionStore, resolveSelection } from "@/chat/model-picker"
import { NEW_THREAD_KEY } from "@/chat/new-chat-context"
import { useProviders } from "@/chat/providers"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import { SettingsCard, SettingsSection } from "@/settings/panes/settings-section"

import { RoutineForm } from "./routine-form"
import { RoutineRow } from "./routine-row"
import { askRoutines } from "./routines-model"

const POLL_MS = 5000

export function RoutinesPane(): JSX.Element {
  const { clients } = useClients()
  const { providers } = useProviders()
  const { threads } = useLiveChat()
  const { setActiveConversationId } = useActiveConversation()
  const { setView } = useActiveView()
  const [routines, setRoutines] = useState<readonly Routine[]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)

  const ask = useCallback(async (command?: RoutineCommand): Promise<boolean> => {
    const answer = await askRoutines(command)
    if (answer.ok) setRoutines(answer.routines)
    if (command !== undefined || !answer.ok) setError(answer.ok ? undefined : answer.message)
    return answer.ok
  }, [])

  useEffect(() => {
    void ask()
    const timer = setInterval(() => void ask(), POLL_MS)
    return () => clearInterval(timer)
  }, [ask])

  const run = async (command: RoutineCommand): Promise<void> => {
    setBusy(true)
    const done = await ask(command)
    setBusy(false)
    if (done && (command.kind === "create" || command.kind === "edit")) setEditing(null)
  }

  const chosen = resolveSelection(modelSelectionStore.forThread(NEW_THREAD_KEY), providers)
  const form = (routine?: Routine): JSX.Element | null => {
    if (chosen === null) return null
    const { providerId, instanceId, model, options } = promptTurn(chosen, providers)
    const provider = providers.find(
      (entry) => entry.instanceId === (chosen.instanceId ?? chosen.providerId),
    )
    const name = findProviderModel(providers, chosen)?.model.name ?? model
    return (
      <RoutineForm
        key={routine?.id ?? "new"}
        routine={routine}
        clients={clients}
        selection={{
          provider: providerId,
          ...(instanceId === undefined ? {} : { instanceId }),
          model,
          options: options ?? [],
        }}
        provider={provider}
        modelName={`${provider?.displayName ?? providerId} · ${name}`}
        busy={busy}
        onSave={(content) =>
          void run(
            routine === undefined
              ? { kind: "create", ...content }
              : { kind: "edit", id: routine.id, ...content },
          )
        }
        onCancel={() => setEditing(null)}
      />
    )
  }

  return (
    <SettingsSection title="Rutinas">
      <span className="text-(--ink-250)">
        Pide algo al agente en los días y a la hora que elijas. Solo funcionan con Aivora abierta:
        si a esa hora está cerrada, esa vez no se hace y aquí lo verás. Cada vez abre una
        conversación nueva.
      </span>
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          {error}
        </p>
      )}
      {clients.length === 0 ? (
        <p className="m-0 text-sm text-[#A1A1AA]">Crea antes un cliente en Ajustes › Clientes.</p>
      ) : chosen === null ? (
        <p className="m-0 text-sm text-[#A1A1AA]">
          Prepara antes un proveedor en Ajustes › Proveedores.
        </p>
      ) : editing === "new" ? (
        form()
      ) : (
        <Button
          type="button"
          variant={editing === null ? "default" : "outline"}
          size="sm"
          className="self-start"
          onClick={() => setEditing("new")}
        >
          Nueva rutina
        </Button>
      )}
      {routines === undefined || routines.length === 0 ? null : (
        <SettingsCard>
          <ul aria-label="Rutinas" className="m-0 flex list-none flex-col p-0">
            {routines.map((routine) => {
              const { id, threadId } = routine
              if (editing === id && chosen !== null) return <li key={id}>{form(routine)}</li>
              return (
                <RoutineRow
                  key={id}
                  routine={routine}
                  client={clients.find((client) => client.id === routine.clientId)}
                  busy={busy}
                  onCommand={(command) => void run(command)}
                  onEdit={() => setEditing(id)}
                  onOpen={
                    threadId !== undefined && threads?.some((thread) => thread.id === threadId)
                      ? () => {
                          setActiveConversationId(threadId)
                          setView("chat")
                        }
                      : undefined
                  }
                />
              )
            })}
          </ul>
        </SettingsCard>
      )}
    </SettingsSection>
  )
}
