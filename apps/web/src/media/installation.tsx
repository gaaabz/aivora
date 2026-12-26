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
  readonly name: string
  readonly desc: string
}

const TEXTS: Readonly<Record<SuitePart, PartText>> = {
  browser: {
    title: "Imágenes diseñadas",
    name: "Chrome Headless Shell y tipos de letra",
    desc: "Es el navegador Chrome sin ventana, y no cambia el que ya uses. Para ofertas, frases, avisos y carruseles, con cualquier agente.",
  },
  video: {
    title: "Vídeos",
    name: "HyperFrames, Chrome y FFmpeg",
    desc: "HyperFrames crea el vídeo con el mismo Chrome y FFmpeg lo guarda. No cambian los que ya tengas.",
  },
  ffmpeg: {
    title: "Edición de vídeo y audio",
    name: "FFmpeg",
    desc: "Para editar vídeos, añadir música y usar fotos HEIC y vídeos MOV de iPhone. Viene incluido en Vídeos.",
  },
  speech: {
    title: "Subtítulos",
    name: "Motor de voz Whisper",
    desc: "Convierte en texto lo que se dice en un vídeo. Funciona en este equipo y el audio nunca se envía a internet.",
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
        desc: "Ya tienes una parte instalada. Solo falta lo que aparece en esta lista.",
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
