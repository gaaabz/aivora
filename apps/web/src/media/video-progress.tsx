import type { VideoJob } from "@aivora/contracts"
import type { JSX } from "react"

import { Progress } from "@/components/ui/progress"

import { useVideoStatus } from "./video-status"

export function jobLabel({ stage, percent }: VideoJob): string {
  switch (stage) {
    case "waiting":
      return "En espera de otro vídeo"
    case "checking":
      return "Comprobando el diseño"
    case "rendering":
      return `Creando el vídeo: ${percent} %`
    case "editing":
      return `Editando el vídeo: ${percent} %`
    case "listening":
      return `Escuchando el vídeo: ${percent} %`
  }
}

export function VideoJobProgress({ job }: { readonly job: VideoJob }): JSX.Element {
  return (
    <span
      data-slot-name="video-progress"
      role="status"
      className="flex min-w-0 items-center gap-3 text-xs text-(--ink-250)"
    >
      {jobLabel(job)}
      {["rendering", "editing", "listening"].includes(job.stage) ? (
        <Progress value={job.percent} aria-label="Progreso del vídeo" className="h-1 w-32" />
      ) : null}
    </span>
  )
}

export function VideoProgress({ target }: { readonly target: string }): JSX.Element | null {
  const job = useVideoStatus().status?.jobs.find(
    ({ pieceId, videoId }) => target === (pieceId ?? videoId),
  )
  return job === undefined ? null : <VideoJobProgress job={job} />
}
