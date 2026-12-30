import { type MemoryStatus, suitePart, type VideoStatus } from "@aivora/contracts"
import { type JSX, useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { InstallProgress, megabytes, PartDetails, partText } from "@/media/installation"
import {
  installParts,
  isAvailable,
  isReady,
  needsPreparation,
  PREPARE_PARTS,
  type PrepareBridges,
  type PrepareFailures,
  type PreparePart,
  type PrepareProgress,
  planParts,
} from "@/media/prepare-parts"
import { readVideoBridge, useVideoStatus } from "@/media/video-status"

import { ENGRAM_SEARCH, engramPlan, engramProblem, engramSize } from "./engram-text"
import { readMemoryBridge, useMemoryStatus } from "./memory-status"

const DECIDE_MS = 1000
const FIRST_SELECTION: ReadonlySet<PreparePart> = new Set(["memory", "video"])

const PART_TEXTS: Readonly<Record<PreparePart, { readonly title: string; readonly desc: string }>> =
  {
    memory: {
      title: "Memoria",
      desc: "Recuerda lo importante de cada cliente, para que no tengas que repetirlo.",
    },
    video: {
      title: "Imágenes y vídeos",
      desc: "Crea en este equipo las imágenes y los vídeos que pides en el chat.",
    },
    speech: {
      title: "Subtítulos (opcional)",
      desc: "Convierte en texto lo que se dice en un vídeo, sin enviar el audio a internet.",
    },
  }

function bridges(): PrepareBridges {
  const { aivora } = globalThis as { aivora?: unknown }
  return { memory: readMemoryBridge(aivora), video: readVideoBridge(aivora) }
}

export function EngramDetails({
  status,
  onSearch,
}: {
  readonly status: MemoryStatus
  readonly onSearch: () => void
}): JSX.Element {
  const problem = engramProblem(status)
  const search = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start"
      disabled={status.checking}
      onClick={onSearch}
    >
      Buscar de nuevo
    </Button>
  )
  return (
    <div className="flex flex-col gap-2 text-xs text-(--ink-200)">
      {problem === undefined ? null : (
        <>
          <p className="m-0 text-foreground">{problem}</p>
          {search}
        </>
      )}
      {status.checking ? (
        <p role="status" className="m-0">
          {ENGRAM_SEARCH}
        </p>
      ) : null}
      <details>
        <summary className="w-fit cursor-pointer">Ver detalles</summary>
        <div className="mt-2 flex flex-col gap-2">
          {engramPlan(status).map((text) => (
            <p key={text} className="m-0">
              {text}
            </p>
          ))}
          {problem === undefined ? search : null}
        </div>
      </details>
    </div>
  )
}

export interface PrepareViewProps {
  readonly memory: MemoryStatus
  readonly video: VideoStatus
  readonly selected: ReadonlySet<PreparePart>
  readonly progress: PrepareProgress | undefined
  readonly failures: PrepareFailures
  readonly ran: boolean
  readonly onToggle: (part: PreparePart) => void
  readonly onSearch: () => void
  readonly onStart: () => void
  readonly onHide: () => void
  readonly onClose: () => void
}

function PrepareRow({
  part,
  memory,
  video,
  selected,
  progress,
  failures,
  onToggle,
  onSearch,
}: PrepareViewProps & { readonly part: PreparePart }): JSX.Element {
  const { title, desc } = PART_TEXTS[part]
  const ready = isReady(part, memory, video)
  const available = isAvailable(part, video)
  const failure = failures[part]
  const planned = planParts(new Set([...selected, part]), memory, video)
  const bytes = planned.find((candidate) => candidate.part === part)?.bytes ?? 0
  const state = ready
    ? "Listo"
    : !available
      ? "No disponible en este equipo"
      : progress?.part === part
        ? "Instalando…"
        : part === "memory"
          ? engramSize(memory)
          : megabytes(bytes)
  return (
    <li className="flex gap-3 rounded-xl border border-white/7 bg-[#121214] px-4 py-3">
      <Checkbox
        aria-label={title}
        className="mt-0.5"
        checked={ready || (available && selected.has(part))}
        disabled={ready || !available || progress !== undefined}
        onCheckedChange={() => onToggle(part)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex justify-between gap-4 text-sm">
          <span className="font-medium text-[#EDEDEF]">{title}</span>
          <span className="flex-none text-xs text-(--ink-200) tabular-nums">{state}</span>
        </div>
        <p className="m-0 text-xs text-(--ink-200)">{desc}</p>
        {failure === undefined || ready ? null : (
          <p role="alert" className="m-0 text-xs wrap-anywhere text-[#FCA5A5]">
            {failure}
          </p>
        )}
        {ready || !available ? null : part === "memory" ? (
          <EngramDetails status={memory} onSearch={onSearch} />
        ) : (
          <PartDetails
            detail={partText(part, video).detail}
            downloads={suitePart(video, part).downloads}
          />
        )}
      </div>
    </li>
  )
}

export function PrepareView(props: PrepareViewProps): JSX.Element {
  const { memory, video, selected, progress, failures, ran, onStart, onHide, onClose } = props
  const plan = planParts(selected, memory, video)
  const total = plan.reduce((sum, { bytes }) => sum + bytes, 0)
  const finished = ran && plan.length === 0
  const failed = plan.some(({ part }) => failures[part] !== undefined)
  return (
    <>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {PREPARE_PARTS.map((part) => (
          <PrepareRow key={part} {...props} part={part} />
        ))}
      </ul>
      {progress === undefined ? null : (
        <div className="flex items-center gap-3 text-sm tabular-nums">
          <InstallProgress percent={progress.percent} className="h-2 flex-1" />
        </div>
      )}
      <div className="flex justify-end gap-2">
        {finished ? null : (
          <Button type="button" variant="ghost" onClick={onClose}>
            Ahora no
          </Button>
        )}
        {progress !== undefined ? (
          <Button type="button" onClick={onHide}>
            Seguir usando Aivora
          </Button>
        ) : finished ? (
          <Button type="button" onClick={onClose}>
            Empezar
          </Button>
        ) : (
          <Button type="button" disabled={plan.length === 0} onClick={onStart}>
            {failed ? "Reintentar" : total === 0 ? "Instalar" : `Instalar (${megabytes(total)})`}
          </Button>
        )}
      </div>
    </>
  )
}

export function PrepareCard({
  progress,
  failed,
  onShow,
}: {
  readonly progress: PrepareProgress | undefined
  readonly failed: boolean
  readonly onShow: () => void
}): JSX.Element {
  return (
    <section
      aria-label="Preparar Aivora"
      className="fixed top-24 right-4 z-40 flex w-72 flex-col gap-2 rounded-xl border border-white/8 bg-[#0F0F11] p-3 text-sm shadow-lg"
    >
      <div className="flex items-center justify-between gap-3">
        <span role="status">
          {progress !== undefined
            ? "Preparando Aivora…"
            : failed
              ? "Algo no se pudo instalar"
              : "Aivora está lista"}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={onShow}>
          Ver
        </Button>
      </div>
      {progress === undefined ? null : (
        <div className="flex items-center gap-3 text-xs tabular-nums">
          <InstallProgress percent={progress.percent} className="h-1 flex-1" />
        </div>
      )}
    </section>
  )
}

function PrepareScreen({ onClose }: { readonly onClose: () => void }): JSX.Element | null {
  const memory = useMemoryStatus(() => true)
  const video = useVideoStatus()
  const [selected, setSelected] = useState(FIRST_SELECTION)
  const [progress, setProgress] = useState<PrepareProgress>()
  const [failures, setFailures] = useState<PrepareFailures>({})
  const [ran, setRan] = useState(false)
  const [hidden, setHidden] = useState(false)
  const stop = useRef<AbortController>(undefined)
  if (memory.status === undefined || video.status === undefined) return null
  const plan = planParts(selected, memory.status, video.status)

  const toggle = (part: PreparePart): void => {
    const next = new Set(selected)
    if (!next.delete(part)) next.add(part)
    setSelected(next)
  }

  const start = async (): Promise<void> => {
    const [first] = plan
    if (first === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    stop.current = controller
    setFailures({})
    setProgress({ part: first.part, percent: 0 })
    if (!selected.has("memory")) await memory.change("decline")
    const result = await installParts(plan, { ...bridges(), signal, report: setProgress })
    if (signal.aborted) return
    await Promise.all([memory.change(), video.change()])
    setFailures(result)
    setRan(true)
    setProgress(undefined)
  }

  const close = (): void => {
    stop.current?.abort()
    void memory.change("decline")
    onClose()
  }

  if (hidden) {
    return (
      <PrepareCard
        progress={progress}
        failed={Object.keys(failures).length > 0}
        onShow={() => setHidden(false)}
      />
    )
  }
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (progress !== undefined) setHidden(true)
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[88vh] gap-4 overflow-y-auto border-white/8 bg-[#0F0F11] sm:max-w-140"
      >
        <DialogTitle className="text-xl">Preparar Aivora</DialogTitle>
        <DialogDescription className="text-sm text-[#D4D4D8]">
          Elige qué instalar. Se hace una sola vez, puedes usar Aivora mientras tanto y todo queda
          también en Ajustes.
        </DialogDescription>
        <PrepareView
          memory={memory.status}
          video={video.status}
          selected={selected}
          progress={progress}
          failures={failures}
          ran={ran}
          onToggle={toggle}
          onSearch={() => void memory.change("look")}
          onStart={() => void start()}
          onHide={() => setHidden(true)}
          onClose={close}
        />
      </DialogContent>
    </Dialog>
  )
}

export function PrepareAivora(): JSX.Element | null {
  const [asks, setAsks] = useState<boolean>()
  useEffect(() => {
    if (asks !== undefined) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let current = true
    const decide = async (): Promise<void> => {
      const needed = await needsPreparation(bridges())
      if (!current) return
      if (needed === undefined) timer = setTimeout(() => void decide(), DECIDE_MS)
      else setAsks(needed)
    }
    void decide()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [asks])
  return asks === true ? <PrepareScreen onClose={() => setAsks(false)} /> : null
}
