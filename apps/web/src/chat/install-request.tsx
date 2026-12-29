import { type SuitePart, suitePart, type VideoStatus } from "@aivora/contracts"
import { type JSX, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  downloadOrigin,
  INSTALL_ACTIONS,
  InstallProgress,
  installingPart,
  installSize,
  megabytes,
  partText,
} from "@/media/installation"
import { useVideoStatus } from "@/media/video-status"
import { isRemote } from "@/remote/only-on-computer"

export const AGENT_GOES_ON = "El agente sigue solo en cuanto termine."
export const DICTATION_GOES_ON = "Al terminar, pulsa Dictar para empezar."

export interface InstallRequestViewProps {
  readonly part: SuitePart
  readonly after: string
  readonly status: VideoStatus | undefined
  readonly busy: boolean
  readonly error: string | null
  readonly remote?: boolean
  readonly onInstall: () => void
  readonly onDismiss: () => void
}

export function InstallRequestView({
  part,
  after,
  status,
  busy,
  error,
  remote = false,
  onInstall,
  onDismiss,
}: InstallRequestViewProps): JSX.Element {
  const needed = status === undefined ? undefined : suitePart(status, part)
  const text = partText(part, status ?? { partial: false })
  const active = status === undefined ? undefined : installingPart(status)
  const state = needed?.install.state
  const offered = needed !== undefined && active === undefined && state !== "installed"
  const problem = error ?? (needed?.install.state === "failed" ? needed.install.message : null)
  return (
    <section
      aria-label="Instalación"
      className="flex flex-col gap-3 px-4 py-3"
      data-slot-name="install-request"
    >
      <div className="flex flex-col gap-1">
        <p role="status" className="m-0 text-sm font-medium text-foreground">
          {state === "installed"
            ? `${text.name}: instalado`
            : active === undefined || status === undefined
              ? `Para seguir falta instalar ${text.name}`
              : `Instalando ${partText(active.part, status).name}…`}
        </p>
        <p className="m-0 text-xs text-(--ink-200)">
          {offered ? `${text.desc} ${installSize(needed)}` : after}
        </p>
      </div>
      {offered && remote ? (
        <p className="m-0 text-xs text-foreground">
          Instálalo en la PC donde corre Aivora: Ajustes › Vídeo e imágenes.
        </p>
      ) : null}
      {offered ? (
        <ul className="m-0 flex max-h-40 list-none flex-col gap-2 overflow-y-auto p-0 text-xs">
          {needed.downloads.map((download) => (
            <li key={download.name} className="flex gap-4">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-foreground">{download.name}</span>
                <span className="wrap-anywhere text-(--ink-250)">{downloadOrigin(download)}</span>
              </span>
              <span className="flex-none text-(--ink-200) tabular-nums">
                {megabytes(download.bytes)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {active === undefined ? null : (
        <div className="flex items-center gap-3 text-sm tabular-nums">
          <InstallProgress percent={active.percent} className="h-1 flex-1" />
        </div>
      )}
      {problem === null || active !== undefined ? null : (
        <p role="alert" className="m-0 text-sm wrap-anywhere text-destructive">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDismiss}>
          {state === "installed" ? "Cerrar" : active === undefined ? "Ahora no" : "No esperar"}
        </Button>
        {offered && !remote ? (
          <Button type="button" size="sm" disabled={busy} onClick={onInstall}>
            {state === "failed" ? "Reintentar" : "Instalar"}
          </Button>
        ) : null}
      </div>
    </section>
  )
}

export function InstallRequestCard({
  part,
  after,
  busy,
  error,
  onDismiss,
}: Pick<InstallRequestViewProps, "part" | "after" | "busy" | "error" | "onDismiss">): JSX.Element {
  const video = useVideoStatus()
  const [starting, setStarting] = useState(false)
  const install = async (): Promise<void> => {
    setStarting(true)
    await video.change(INSTALL_ACTIONS[part])
    setStarting(false)
  }
  return (
    <InstallRequestView
      part={part}
      after={after}
      status={video.status}
      busy={busy || starting}
      error={error ?? video.error ?? null}
      remote={isRemote()}
      onInstall={() => void install()}
      onDismiss={onDismiss}
    />
  )
}
