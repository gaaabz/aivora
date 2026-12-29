import type {
  ProviderAuthStatus,
  ProviderSetup,
  ProviderSetupCommand,
  ProviderStatus,
} from "@aivora/contracts"
import type { JSX, ReactNode } from "react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { megabytes } from "@/media/installation"

import { providerInfo } from "../provider-status-model"
import { SettingsCard } from "./settings-section"

export type OnProviderSetup = (command: ProviderSetupCommand) => void

export function setupLabel(
  setup: ProviderSetup | undefined,
  auth?: ProviderAuthStatus,
): string | undefined {
  if (setup === undefined) return undefined
  const { state, task, percent, latest } = setup
  const progress = percent === undefined ? "…" : ` ${percent} %`
  if (task === "install") return `Instalando${progress}`
  if (task === "update") return `Actualizando${progress}`
  if (task === "sign-in") return "Iniciando sesión…"
  if (state === "unsupported") return "No disponible en este equipo"
  if (state === "missing") return "Sin instalar"
  return latest === undefined || auth === "unauthenticated" ? undefined : `Versión nueva: ${latest}`
}

function Step({
  title,
  desc,
  children,
}: {
  readonly title: string
  readonly desc: string
  readonly children?: ReactNode
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <span className="font-semibold">{title}</span>
        <span className="text-xs wrap-anywhere text-[#A1A1AA]">{desc}</span>
      </div>
      {children === undefined ? null : (
        <div className="flex flex-none items-center gap-2">{children}</div>
      )}
    </div>
  )
}

function CodeForm({ onSend }: { readonly onSend: (code: string) => void }): JSX.Element {
  const [code, setCode] = useState("")
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (code.trim() !== "") onSend(code.trim())
      }}
    >
      <Input
        value={code}
        onChange={(event) => setCode(event.target.value)}
        placeholder="Si la página te da un código, pégalo aquí"
        aria-label="Código de inicio de sesión"
        autoComplete="off"
        spellCheck={false}
        className="h-8 min-w-48 flex-1 rounded-lg border-white/10 bg-[#141416] px-3 text-[#EDEDEF]"
      />
      <Button type="submit" variant="outline" size="sm" disabled={code.trim() === ""}>
        Enviar código
      </Button>
    </form>
  )
}

export interface ProviderSetupCardProps {
  readonly setup: ProviderSetup
  readonly instanceId?: string
  readonly auth?: ProviderAuthStatus
  readonly installed?: ProviderStatus["installed"]
  readonly ownPath?: boolean
  readonly secondary?: boolean
  readonly onChange: OnProviderSetup
}

export function ProviderSetupCard({
  setup,
  instanceId,
  auth,
  installed = false,
  ownPath = false,
  secondary = false,
  onChange,
}: ProviderSetupCardProps): JSX.Element | null {
  const { driver, state, task, percent, latest, signInUrl } = setup
  const { name } = providerInfo(driver)
  const cancel = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => onChange({ action: "cancel", driver })}
    >
      Cancelar
    </Button>
  )
  const steps: JSX.Element[] = []

  if (task === "install" || task === "update") {
    const title = task === "install" ? `Instalando ${name}` : `Actualizando ${name}`
    const own = task === "update" && setup.origin === "own"
    steps.push(
      <div key="work" role="status" className="flex flex-col gap-3">
        <Step
          title={percent === undefined ? title : `${title}: ${percent} %`}
          desc={
            own
              ? `${name} se actualiza con su propio actualizador.`
              : percent === undefined
                ? "Comprobando la versión oficial y el programa…"
                : `Descargando desde ${setup.source}. Puedes seguir usando Aivora.`
          }
        >
          {own ? null : cancel}
        </Step>
        {percent === undefined ? null : (
          <Progress value={percent} aria-label="Progreso de la descarga" className="h-2" />
        )}
      </div>,
    )
  } else if (task === "sign-in") {
    steps.push(
      <div key="sign-in" role="status" className="flex flex-col gap-3">
        <Step
          title={`Inicia sesión en ${name}`}
          desc="Termina los pasos en tu navegador. Aivora no guarda tu contraseña ni tu sesión."
        >
          {cancel}
        </Step>
        {signInUrl === undefined ? null : (
          <>
            <a
              href={signInUrl}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-8 w-fit items-center text-xs text-brand underline underline-offset-2"
            >
              ¿No se abrió el navegador? Abrir la página
            </a>
            {driver === "claude" ? (
              <CodeForm onSend={(code) => onChange({ action: "code", driver, code })} />
            ) : null}
          </>
        )}
      </div>,
    )
  } else if (!ownPath && state === "unsupported") {
    steps.push(
      <Step
        key="unsupported"
        title={`${name} no se puede instalar aquí`}
        desc={`No hay una versión oficial para este equipo (${setup.device}).`}
      />,
    )
  } else if (!ownPath && state === "missing") {
    const size = setup.downloadBytes
    steps.push(
      <Step
        key="missing"
        title={`${name} no está instalado`}
        desc={`${size === undefined ? "Descarga" : `Descarga de ${megabytes(size)}`} oficial desde ${setup.source}. Aivora la comprueba antes de usarla.`}
      >
        <Button
          type="button"
          variant={secondary ? "outline" : "default"}
          size="sm"
          onClick={() => onChange({ action: "install", driver })}
        >
          {setup.error === undefined ? "Instalar" : "Reintentar"}
        </Button>
      </Step>,
    )
  } else {
    if (installed && auth === "unauthenticated" && instanceId !== undefined) {
      steps.push(
        <Step
          key="session"
          title="Falta iniciar sesión"
          desc={`Se abre la página oficial de ${name} en tu navegador.`}
        >
          <Button
            type="button"
            variant={secondary ? "outline" : "default"}
            size="sm"
            onClick={() => onChange({ action: "sign-in", driver, instanceId })}
          >
            Iniciar sesión
          </Button>
        </Step>,
      )
    }
    if (!ownPath && latest !== undefined) {
      const how =
        setup.updateCommand === undefined
          ? "Actualízalo de la misma forma en que lo instalaste."
          : `Lo instalaste fuera de Aivora. Para actualizarlo, ejecuta «${setup.updateCommand}».`
      steps.push(
        <Step
          key="update"
          title={`Hay una versión nueva: ${latest}`}
          desc={
            setup.canUpdate
              ? `Tienes la ${setup.version}. ${
                  setup.origin === "managed"
                    ? "Si algo falla, sigues con la actual."
                    : "Se usa el actualizador oficial de tu copia."
                }`
              : how
          }
        >
          {setup.canUpdate ? (
            <Button
              type="button"
              variant={secondary || steps.length > 0 ? "outline" : "default"}
              size="sm"
              onClick={() => onChange({ action: "update", driver })}
            >
              Actualizar
            </Button>
          ) : null}
        </Step>,
      )
    }
  }

  if (steps.length === 0 && setup.error === undefined) return null
  return (
    <SettingsCard>
      <div className="flex flex-col gap-4 p-4" data-slot-name="provider-setup">
        {setup.error === undefined ? null : (
          <p role="alert" className="m-0 text-sm wrap-anywhere text-[#FCA5A5]">
            {setup.error}
          </p>
        )}
        {steps}
      </div>
    </SettingsCard>
  )
}
