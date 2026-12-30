import {
  type InstallablePart,
  SUITE_PARTS,
  type SuitePart,
  suitePart,
  type VideoDownload,
  type VideoStatus,
  type VideoSuiteAction,
} from "@aivora/contracts"
import type { JSX } from "react"

import { Progress } from "@/components/ui/progress"

export interface PartText {
  readonly title: string
  readonly desc: string
  readonly detail: string
}

const TEXTS: Readonly<Record<SuitePart, PartText>> = {
  browser: {
    title: "Imágenes diseñadas",
    desc: "Crea ofertas, frases, avisos y carruseles con cualquier agente.",
    detail:
      "Usa Chrome Headless Shell y tipos de letra libres. Es el navegador Chrome sin ventana, y no cambia el que ya uses.",
  },
  video: {
    title: "Vídeos",
    desc: "Crea en este equipo los vídeos que pides en el chat.",
    detail:
      "Usa HyperFrames, Chrome y FFmpeg. HyperFrames crea el vídeo con Chrome y FFmpeg lo guarda. No cambian los que ya tengas.",
  },
  ffmpeg: {
    title: "Edición de vídeo y audio",
    desc: "Edita vídeos, añade música y abre fotos HEIC y vídeos MOV de iPhone. Viene incluido en Vídeos.",
    detail: "Usa FFmpeg. No cambia el que ya tengas.",
  },
  speech: {
    title: "Subtítulos",
    desc: "Convierte en texto lo que se dice en un vídeo. Funciona en este equipo y el audio nunca se envía a internet.",
    detail: "Usa el motor de voz Whisper.",
  },
}

export const INSTALL_ACTIONS: Readonly<Record<SuitePart, VideoSuiteAction>> = {
  video: "install",
  browser: "install_browser",
  ffmpeg: "install_ffmpeg",
  speech: "install_speech",
}

export function partText(part: SuitePart, { partial }: Pick<VideoStatus, "partial">): PartText {
  return part === "video" && partial
    ? {
        ...TEXTS.video,
        desc: `${TEXTS.video.desc} Ya tienes una parte instalada: solo falta el resto.`,
      }
    : TEXTS[part]
}

export function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`
}

export function installSize({ downloads, installedBytes }: InstallablePart): string {
  const total = downloads.reduce((sum, { bytes }) => sum + bytes, 0)
  return `Descarga ${megabytes(total)} y ocupa ${megabytes(installedBytes)} en el disco. Aivora comprueba cada archivo antes de instalarlo.`
}

export function downloadOrigin({ source, legal }: VideoDownload): string {
  return `Desde ${source}${
    legal === undefined ? "" : `. Autor: ${legal.author}. Licencia: ${legal.license}`
  }`
}

export function installingPart(
  status: VideoStatus,
): { readonly part: SuitePart; readonly percent: number } | undefined {
  for (const part of SUITE_PARTS) {
    const { install } = suitePart(status, part)
    if (install.state === "installing") return { part, percent: install.percent }
  }
  return undefined
}

export function PartDetails({
  detail,
  downloads,
}: {
  readonly detail: string
  readonly downloads: readonly VideoDownload[]
}): JSX.Element {
  return (
    <details className="text-xs text-(--ink-200)">
      <summary className="w-fit cursor-pointer">Ver detalles</summary>
      <p className="mt-2 mb-0">{detail}</p>
      <ul className="m-0 mt-2 flex max-h-40 list-none flex-col gap-2 overflow-y-auto p-0">
        {downloads.map((download) => (
          <li key={download.name} className="flex gap-4">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-foreground">{download.name}</span>
              <span className="wrap-anywhere text-(--ink-250)">{downloadOrigin(download)}</span>
            </span>
            {download.legal === undefined ? null : (
              <a
                href={download.legal.sourceCode}
                target="_blank"
                rel="noreferrer"
                className="flex-none text-brand underline underline-offset-2"
              >
                Código fuente
              </a>
            )}
            <span className="flex-none tabular-nums">{megabytes(download.bytes)}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function InstallProgress({
  percent,
  className,
}: {
  readonly percent: number
  readonly className: string
}): JSX.Element {
  return (
    <>
      <span role="status">{`${percent} %`}</span>
      <Progress value={percent} aria-label="Progreso de la instalación" className={className} />
    </>
  )
}
