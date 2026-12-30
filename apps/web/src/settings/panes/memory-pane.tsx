import type { MemoryAction, MemoryStatus } from "@aivora/contracts"
import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ClientMemory } from "@/memory/client-memory"
import { engramSize } from "@/memory/engram-text"
import { useMemoryStatus } from "@/memory/memory-status"
import { EngramDetails } from "@/memory/memory-welcome"
import { ObsidianNotes } from "@/memory/obsidian-notes"
import { isRemote, OnlyOnComputer } from "@/remote/only-on-computer"

import { SettingsCard, SettingsRow, SettingsSection } from "./settings-section"

const TASK_LABELS = {
  start: "Iniciando",
  install: "Instalando",
  repair: "Reparando",
  update: "Actualizando",
} as const

const STATE_TEXT = {
  unsupported: ["No disponible", "Aivora no puede usar la memoria en este equipo."],
  absent: ["Sin instalar", "Aivora funciona sin memoria. Puedes activarla cuando quieras."],
  declined: ["Sin instalar", "Aivora funciona sin memoria. Puedes activarla cuando quieras."],
  working: ["Trabajando", "Puedes seguir usando Aivora."],
  ready: [
    "Funciona",
    "Lo que recuerda se guarda solo en este equipo, aparte de la memoria de tu propio Engram si lo usas.",
  ],
  stopped: ["Detenida", "Aivora sigue funcionando sin memoria. Pulsa «Reparar»."],
} as const

export interface MemoryPaneViewProps {
  readonly status: MemoryStatus | undefined
  readonly error: string | undefined
  readonly onChange: (action: MemoryAction) => void
}

function checkedText({ checking, checkedAt }: MemoryStatus): string {
  if (checking) return "Buscando una versión nueva…"
  if (checkedAt === undefined) return "Todavía no se ha buscado una versión nueva."
  const date = new Date(checkedAt).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })
  return `Última búsqueda: ${date}`
}

function StateControl({
  status,
  onChange,
}: {
  readonly status: MemoryStatus
  readonly onChange: (action: MemoryAction) => void
}): JSX.Element | null {
  const { state, percent } = status
  if (state === "absent" || state === "declined") {
    return (
      <Button
        type="button"
        size="sm"
        disabled={status.checking}
        onClick={() => onChange("install")}
      >
        {`Activar la memoria (${engramSize(status)})`}
      </Button>
    )
  }
  if (state === "working" && percent !== undefined) {
    return (
      <div className="flex flex-none items-center gap-3">
        <span>{`${percent} %`}</span>
        <Progress value={percent} aria-label="Progreso de la descarga" className="h-2 w-28" />
      </div>
    )
  }
  if (state !== "ready" && state !== "stopped") return null
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => onChange("repair")}>
      Reparar
    </Button>
  )
}

export function MemoryPaneView({ status, error, onChange }: MemoryPaneViewProps): JSX.Element {
  const failure = error ?? status?.error
  const [title, desc] = STATE_TEXT[status?.state ?? "unsupported"]
  const missing = status?.state === "absent" || status?.state === "declined"
  const working = status?.state === "working"
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Memoria</h2>
        <span className="text-(--ink-250)">
          Guarda en este equipo lo importante de cada cliente, para que no tengas que repetirlo.
        </span>
      </div>
      {failure === undefined ? null : (
        <p role="alert" className="m-0 text-sm wrap-anywhere text-[#FCA5A5]">
          {failure}
        </p>
      )}
      {status === undefined ? null : (
        <SettingsSection title="Estado">
          <SettingsCard>
            <div role="status">
              <SettingsRow
                first
                title={status.task === undefined ? title : TASK_LABELS[status.task]}
                desc={desc}
              >
                <StateControl status={status} onChange={onChange} />
              </SettingsRow>
            </div>
            {missing ? (
              <div className="border-t border-white/6 px-4 py-3">
                <EngramDetails status={status} onSearch={() => onChange("look")} />
              </div>
            ) : null}
            {status.version === undefined ? null : (
              <>
                <SettingsRow
                  first={false}
                  title={`Engram ${status.version}`}
                  desc={checkedText(status)}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={working || status.checking}
                    onClick={() => onChange("check")}
                  >
                    Comprobar
                  </Button>
                </SettingsRow>
                {status.latest === undefined ? null : (
                  <SettingsRow
                    first={false}
                    title={`Hay una versión nueva: ${status.latest}`}
                    desc="Se descarga desde la página oficial de Engram en GitHub. Antes de cambiar, Aivora guarda una copia. Si algo falla, vuelve a la versión actual."
                  >
                    <Button
                      type="button"
                      size="sm"
                      disabled={working}
                      onClick={() => onChange("update")}
                    >
                      Actualizar
                    </Button>
                  </SettingsRow>
                )}
              </>
            )}
          </SettingsCard>
        </SettingsSection>
      )}
    </>
  )
}

export function MemoryPane(): JSX.Element {
  const { status, error, change, setFolder } = useMemoryStatus(() => true)
  const remote = isRemote()
  return (
    <>
      {remote ? (
        <OnlyOnComputer title="Memoria" />
      ) : (
        <MemoryPaneView status={status} error={error} onChange={(action) => void change(action)} />
      )}
      {remote || status?.version === undefined ? null : (
        <ObsidianNotes status={status} onFolder={setFolder} />
      )}
      {status?.state === "ready" ? (
        <div className="[&_h3]:text-base">
          <ClientMemory
            title="Conversaciones sin cliente"
            desc="Lo que Aivora recuerda de los chats que no son de ningún cliente. Lo de cada cliente está en su ficha."
          />
        </div>
      ) : null}
    </>
  )
}
