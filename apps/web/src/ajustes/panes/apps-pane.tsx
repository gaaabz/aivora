import type {
  BrowserProfileOperation,
  BrowserProfileStatus,
  InstallablePart,
  MemoryState,
} from "@aivora/contracts"
import type { JSX } from "react"
import { useCallback, useEffect, useState } from "react"

import { runProfile } from "@/clients/client-browser"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { DialogClose } from "@/components/ui/dialog"
import { useVideoStatus } from "@/media/video-status"
import { useMemoryStatus } from "@/memory/memory-status"
import { usePublications } from "@/publications/publications-context"

import type { NetworkTarget } from "../open-network"
import type { SettingsPaneId } from "../settings-nav"
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "./settings-section"

export const NETWORKS = [
  {
    name: "Instagram",
    url: "https://www.instagram.com/",
    group: "Meta",
    field: "metaEnabled",
    enable: "enable_meta",
  },
  {
    name: "Facebook",
    url: "https://www.facebook.com/",
    group: "Meta",
    field: "metaEnabled",
    enable: "enable_meta",
  },
  {
    name: "TikTok",
    url: "https://www.tiktok.com/",
    group: "TikTok",
    field: "tiktokEnabled",
    enable: "enable_tiktok",
  },
] as const

const MEMORY_TEXT: Readonly<Record<MemoryState, string>> = {
  unsupported: "No disponible en este equipo",
  absent: "Sin instalar",
  declined: "Sin instalar",
  working: "Trabajando",
  ready: "Funciona",
  stopped: "Detenida",
}

export function installText({ install }: InstallablePart): string {
  switch (install.state) {
    case "installed":
      return "Instalado"
    case "installing":
      return `Instalando, ${install.percent} %`
    case "failed":
      return "La instalación falló"
    case "absent":
      return "Sin instalar"
  }
}

export interface NetworkRowsProps {
  readonly profile: BrowserProfileStatus | undefined
  readonly busy: boolean
  readonly publishing: boolean
  readonly onRun: (operation: BrowserProfileOperation) => void
  readonly onOpen: ((url: string) => void) | undefined
}

export function NetworkRows({
  profile,
  busy,
  publishing,
  onRun,
  onOpen,
}: NetworkRowsProps): JSX.Element {
  const disabled = busy || profile === undefined || profile.restartNeeded
  return (
    <>
      {NETWORKS.map(({ name, url, group, field, enable }) => (
        <SettingsRow
          key={name}
          first={false}
          title={name}
          desc={
            profile?.[field] === true
              ? "Permitido para este cliente. Aivora no sabe si la sesión está iniciada: lo ves al abrir."
              : `Sin permitir. Al permitirlo se activa ${group} en el navegador de este cliente.`
          }
        >
          {profile?.[field] !== true ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              aria-label={`Permitir ${name}`}
              onClick={() => onRun(enable)}
            >
              Permitir
            </Button>
          ) : onOpen === undefined ? null : (
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || publishing}
                aria-label={`Abrir ${name}`}
                onClick={() => onOpen(url)}
              >
                Abrir
              </Button>
            </DialogClose>
          )}
        </SettingsRow>
      ))}
    </>
  )
}

function Accounts({
  onOpenNetwork,
}: {
  readonly onOpenNetwork: ((target: NetworkTarget) => void) | undefined
}): JSX.Element {
  const { clients } = useClients()
  const { shown } = usePublications()
  const [picked, setPicked] = useState<string>()
  const clientId = (clients.find(({ id }) => id === picked) ?? clients[0])?.id
  const [profile, setProfile] = useState<BrowserProfileStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const run = useCallback(
    async (operation: BrowserProfileOperation, current: () => boolean = () => true) => {
      if (clientId === undefined) return
      setBusy(true)
      const outcome = await runProfile(window.aivora?.browser, clientId, operation)
      if (!current()) return
      setBusy(false)
      setError(outcome.ok ? undefined : outcome.message)
      if (outcome.ok) setProfile(outcome.profile)
    },
    [clientId],
  )

  useEffect(() => {
    let current = true
    setProfile(undefined)
    void run("status", () => current)
    return () => {
      current = false
    }
  }, [run])

  if (clientId === undefined) {
    return (
      <p className="m-0 text-sm text-[#A1A1AA]">
        Crea un cliente en Ajustes › Clientes para abrir sus redes.
      </p>
    )
  }
  return (
    <>
      <SettingsCard>
        <SettingsRow
          first
          title="Cliente"
          desc="Cada cliente tiene su propio navegador, con sus propias sesiones."
        >
          <SettingsSelect
            label="Cliente"
            value={clientId}
            options={clients.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={setPicked}
          />
        </SettingsRow>
        <NetworkRows
          profile={profile}
          busy={busy}
          publishing={shown !== undefined}
          onRun={(operation) => void run(operation)}
          onOpen={
            onOpenNetwork === undefined ? undefined : (url) => onOpenNetwork({ clientId, url })
          }
        />
      </SettingsCard>
      {shown === undefined ? null : (
        <p role="status" className="m-0 text-sm text-[#FCD34D]">
          Cierra el panel de publicación antes de abrir una red.
        </p>
      )}
      {profile?.restartNeeded === true ? (
        <p role="status" className="m-0 text-sm text-[#FCD34D]">
          El navegador de este cliente se está borrando. Reinicia Aivora para volver a usarlo.
        </p>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          {error}
        </p>
      )}
    </>
  )
}

function Tools({
  onPaneChange,
}: {
  readonly onPaneChange: (pane: SettingsPaneId) => void
}): JSX.Element {
  const memory = useMemoryStatus(({ state }) => state === "working")
  const video = useVideoStatus()
  const media = (part: InstallablePart | undefined): string =>
    part === undefined
      ? (video.error ?? "Consultando…")
      : video.status?.supported === false
        ? "No disponible en este equipo"
        : installText(part)
  const tools: readonly (readonly [string, string, SettingsPaneId, string])[] = [
    [
      "Memoria",
      "Engram recuerda lo importante de cada cliente.",
      "memory",
      memory.status === undefined
        ? (memory.error ?? "Consultando…")
        : MEMORY_TEXT[memory.status.state],
    ],
    ["Vídeos", "HyperFrames, Chrome y FFmpeg.", "video", media(video.status)],
    [
      "Fotos e imágenes diseñadas",
      "Chrome sin ventana y tipos de letra.",
      "video",
      media(video.status?.browser),
    ],
    [
      "Subtítulos y dictado",
      "Whisper, el motor de voz de este equipo.",
      "video",
      media(video.status?.speech),
    ],
  ]
  return (
    <SettingsCard>
      {tools.map(([name, desc, pane, state], index) => (
        <SettingsRow key={name} first={index === 0} title={name} desc={desc}>
          <span className="flex-none text-xs text-[#A1A1AA]">{state}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Ver ${name}`}
            onClick={() => onPaneChange(pane)}
          >
            Ver
          </Button>
        </SettingsRow>
      ))}
    </SettingsCard>
  )
}

export interface AppsPaneProps {
  readonly onPaneChange: (pane: SettingsPaneId) => void
  readonly onOpenNetwork: ((target: NetworkTarget) => void) | undefined
}

export function AppsPane({ onPaneChange, onOpenNetwork }: AppsPaneProps): JSX.Element {
  return (
    <>
      <SettingsSection title="Redes de cada cliente">
        <span className="text-(--ink-250)">
          Tú inicias sesión en el navegador de Aivora. Aivora solo guarda el acceso si se lo
          permites; lo ves y lo borras en Ajustes › Claves. Para cerrar la sesión o borrar el
          perfil, abre el cliente en Ajustes › Clientes.
        </span>
        <Accounts onOpenNetwork={onOpenNetwork} />
      </SettingsSection>
      <SettingsSection title="Herramientas incluidas">
        <Tools onPaneChange={onPaneChange} />
      </SettingsSection>
    </>
  )
}
