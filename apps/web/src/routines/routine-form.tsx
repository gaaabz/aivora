import {
  type Client,
  type ModelSelection,
  type ProviderStatus,
  ROUTINE_LIMITS,
  type Routine,
  type RoutineContent,
  type RuntimeMode,
} from "@aivora/contracts"
import type { JSX } from "react"
import { useId, useState } from "react"

import { SettingsSelect } from "@/ajustes/panes/settings-section"
import { resolveRuntimeMode, runtimeModeChoices, runtimeModeInfo } from "@/chat/runtime-modes"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { WEEK } from "./routines-model"

export interface RoutineFormProps {
  readonly routine?: Routine | undefined
  readonly clients: readonly Client[]
  readonly selection: ModelSelection
  readonly provider: ProviderStatus | undefined
  readonly modelName: string
  readonly busy: boolean
  readonly onSave: (content: RoutineContent) => void
  readonly onCancel: () => void
}

export function RoutineForm({
  routine,
  clients,
  selection,
  provider,
  modelName,
  busy,
  onSave,
  onCancel,
}: RoutineFormProps): JSX.Element {
  const id = useId()
  const supported = provider?.supportedRuntimeModes ?? []
  const [clientId, setClientId] = useState(routine?.clientId ?? clients[0]?.id ?? "")
  const [prompt, setPrompt] = useState(routine?.prompt ?? "")
  const [days, setDays] = useState<readonly string[]>(
    () => routine?.days.map(String) ?? ["1", "2", "3", "4", "5"],
  )
  const [time, setTime] = useState(routine?.time ?? "09:00")
  const [mode, setMode] = useState<RuntimeMode>(() =>
    resolveRuntimeMode(routine?.runtimeMode ?? "approval-required", supported),
  )
  const ready = clientId !== "" && prompt.trim() !== "" && days.length > 0 && time !== ""

  return (
    <form
      aria-label={routine === undefined ? "Nueva rutina" : "Editar la rutina"}
      className="flex flex-col gap-4 rounded-xl border border-white/7 bg-[#121214] p-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || busy) return
        onSave({
          clientId,
          prompt: prompt.trim(),
          days: days.map(Number),
          time,
          selection,
          runtimeMode: mode,
        })
      }}
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-prompt`}>Qué debe hacer el agente</Label>
        <Textarea
          id={`${id}-prompt`}
          value={prompt}
          maxLength={ROUTINE_LIMITS.promptLength}
          onChange={(event) => setPrompt(event.currentTarget.value)}
          placeholder="Ejemplo: prepara tres ideas de publicación para esta semana"
          className="min-h-24"
        />
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Cliente</span>
          <SettingsSelect
            label="Cliente"
            value={clientId}
            options={clients.map(({ id: value, name }) => ({ value, label: name }))}
            onChange={setClientId}
          />
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Días</span>
          <ToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            aria-label="Días"
            value={[...days]}
            onValueChange={setDays}
          >
            {WEEK.map(([day, short, name]) => (
              <ToggleGroupItem
                key={day}
                value={String(day)}
                aria-label={name}
                className="data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                {short}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-time`}>Hora</Label>
          <Input
            id={`${id}-time`}
            type="time"
            value={time}
            onChange={(event) => setTime(event.currentTarget.value.slice(0, 5))}
            className="h-8 w-36 scheme-dark"
          />
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Acceso</span>
          <SettingsSelect
            label="Acceso"
            value={mode}
            options={runtimeModeChoices(supported, provider?.displayName ?? "")
              .filter(({ disabled }) => !disabled)
              .map(({ mode: value, label }) => ({ value, label }))}
            onChange={setMode}
          />
        </div>
      </div>
      <p className="m-0 text-xs text-(--ink-250)">
        {runtimeModeInfo(mode).description} Usará {modelName}, lo que tienes elegido ahora para las
        conversaciones nuevas.
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={!ready || busy}>
          {routine === undefined ? "Crear en pausa" : "Guardar"}
        </Button>
      </div>
    </form>
  )
}
