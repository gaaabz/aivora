import {
  type InstallablePart,
  PART_SYSTEMS,
  type SuitePart,
  suitePart,
  type VideoStatus,
  type VideoSuiteAction,
} from "@aivora/contracts"
import type { JSX } from "react"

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

import { SettingsCard, SettingsRow, SettingsSection } from "./settings-section"

const PANE_ORDER: readonly SuitePart[] = ["browser", "video", "ffmpeg", "speech"]

export interface VideoPaneViewProps {
  readonly status: VideoStatus | undefined
  readonly error: string | undefined
  readonly onChange: (action: VideoSuiteAction) => void
}

interface InstallProps {
  readonly part: InstallablePart
  readonly action: VideoSuiteAction
  readonly busy: boolean
  readonly onChange: (action: VideoSuiteAction) => void
}

function InstallControl({ part: { install }, action, busy, onChange }: InstallProps): JSX.Element {
  if (install.state === "installed") return <span className="text-success">Instalado</span>
  if (install.state === "installing") {
    return (
      <div className="flex flex-none items-center gap-3">
        <InstallProgress percent={install.percent} className="h-1 w-28" />
        <Button type="button" variant="outline" size="sm" onClick={() => onChange("cancel")}>
          Cancelar
        </Button>
      </div>
    )
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      onClick={() => onChange(action)}
    >
      {install.state === "failed" ? "Reintentar" : "Descargar e instalar"}
    </Button>
  )
}

function InstallSection({
  title,
  name,
  desc,
  ...props
}: InstallProps & {
  readonly title: string
  readonly name: string
  readonly desc: string
}): JSX.Element {
  const { install, downloads } = props.part
  return (
    <SettingsSection title={title}>
      <SettingsCard>
        <SettingsRow first title={name} desc={`${desc} ${installSize(props.part)}`}>
          <InstallControl {...props} />
        </SettingsRow>
        {downloads.map((download) => (
          <SettingsRow
            key={download.name}
            first={false}
            title={download.name}
            desc={downloadOrigin(download)}
          >
            {download.legal === undefined ? null : (
              <a
                href={download.legal.sourceCode}
                target="_blank"
                rel="noreferrer"
                className="flex-none text-xs text-brand underline underline-offset-2"
              >
                Código fuente
              </a>
            )}
            <span className="flex-none font-mono text-xs text-[#A1A1AA]">
              {megabytes(download.bytes)}
            </span>
          </SettingsRow>
        ))}
      </SettingsCard>
      {install.state === "failed" ? (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          {install.message}
        </p>
      ) : null}
    </SettingsSection>
  )
}

function UnavailableSection({
  part,
  status,
}: {
  readonly part: SuitePart
  readonly status: VideoStatus
}): JSX.Element {
  const { title, name } = partText(part, status)
  return (
    <SettingsSection title={title}>
      <SettingsCard>
        <SettingsRow
          first
          title={name}
          desc={`Todavía no está disponible en este equipo. Solo funciona en ${PART_SYSTEMS[part]}.`}
        >
          <span className="flex-none text-xs text-[#A1A1AA]">No disponible</span>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  )
}

export function VideoPaneView({ status, error, onChange }: VideoPaneViewProps): JSX.Element {
  const busy = status !== undefined && installingPart(status) !== undefined
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Vídeo e imágenes</h2>
        <span className="text-(--ink-250)">
          Herramientas para que los agentes creen imágenes y vídeos en este equipo. No necesitan
          cuenta ni envían datos de uso.
        </span>
      </div>
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-sm text-[#FCA5A5]">
          {error}
        </p>
      )}
      {status === undefined
        ? null
        : PANE_ORDER.map((part) =>
            suitePart(status, part).supported ? (
              <InstallSection
                key={part}
                {...partText(part, status)}
                part={suitePart(status, part)}
                action={INSTALL_ACTIONS[part]}
                busy={busy}
                onChange={onChange}
              />
            ) : (
              <UnavailableSection key={part} part={part} status={status} />
            ),
          )}
    </>
  )
}

export function VideoPane(): JSX.Element {
  const { status, error, change } = useVideoStatus()
  return <VideoPaneView status={status} error={error} onChange={(action) => void change(action)} />
}
