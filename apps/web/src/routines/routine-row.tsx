import type { Client, Routine, RoutineCommand } from "@aivora/contracts"
import type { JSX } from "react"
import { useState } from "react"

import { SettingsSwitch } from "@/ajustes/panes/settings-section"
import { runtimeModeInfo } from "@/chat/runtime-modes"
import { Button } from "@/components/ui/button"
import { DialogClose } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

import { outcomeText, scheduleText } from "./routines-model"

export interface RoutineRowProps {
  readonly routine: Routine
  readonly client: Client | undefined
  readonly busy: boolean
  readonly onCommand: (command: RoutineCommand) => void
  readonly onEdit: () => void
  readonly onOpen: (() => void) | undefined
}

export function RoutineRow({
  routine,
  client,
  busy,
  onCommand,
  onEdit,
  onOpen,
}: RoutineRowProps): JSX.Element {
  const { id, prompt, enabled, last, runtimeMode, selection } = routine
  const [deleting, setDeleting] = useState(false)
  const problem = last !== undefined && !["started", "tried"].includes(last.result)
  return (
    <li className="flex flex-col gap-3 border-t border-white/6 px-4 py-3 first:border-t-0">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="line-clamp-2 font-medium text-[#EDEDEF]">{prompt}</span>
          <span className="text-xs text-(--ink-250)">
            {`${client?.name ?? "Cliente desconocido"} · ${scheduleText(routine)}${enabled ? "" : " · En pausa"}`}
          </span>
          <span className="text-xs text-(--ink-250)">
            {`${selection.model} · ${runtimeModeInfo(runtimeMode).label}`}
          </span>
          {last === undefined ? null : (
            <span className={cn("text-xs", problem ? "text-[#FCD34D]" : "text-(--ink-250)")}>
              {outcomeText(last)}
            </span>
          )}
        </div>
        <SettingsSwitch
          label={`Activar la rutina: ${prompt.slice(0, 80)}`}
          checked={enabled}
          onCheckedChange={(checked) => onCommand({ kind: "enable", id, enabled: checked })}
        />
      </div>
      {deleting ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1 text-sm">
            ¿Borrar esta rutina? Sus conversaciones se conservan.
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDeleting(false)}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={() => onCommand({ kind: "delete", id })}
          >
            Borrar
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onCommand({ kind: "try", id })}
          >
            Probar ahora
          </Button>
          {onOpen === undefined ? null : (
            <DialogClose asChild>
              <Button type="button" variant="outline" size="sm" onClick={onOpen}>
                Abrir conversación
              </Button>
            </DialogClose>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onEdit}>
            Editar
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDeleting(true)}>
            Borrar…
          </Button>
        </div>
      )}
    </li>
  )
}
