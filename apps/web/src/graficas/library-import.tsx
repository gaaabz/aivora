import { type ImportedFile, LIBRARY_LIMITS } from "@aivora/contracts"
import { PlusIcon, XIcon } from "lucide-react"
import { type JSX, type ReactNode, useState } from "react"

import { NO_CLIENT } from "@/clients/client-choice"
import { ClientPicker } from "@/clients/client-picker"
import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { VideoSettingsButton } from "@/media/video-settings"

import type { ImportRun, Library } from "./use-library"

const MEGABYTE = 1024 * 1024

export const IMPORT_TYPES =
  "image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif,video/mp4,video/quicktime,.mov,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,.mp3,.m4a,.wav"

function PickClient({
  onPick,
  onPicked,
  children,
}: {
  readonly onPick: (clientId: string) => void
  readonly onPicked?: () => void
  readonly children: JSX.Element
}): JSX.Element {
  const { clients } = useClients()
  return (
    <ClientPicker
      align="end"
      title="¿De qué cliente son?"
      clients={clients}
      selectedId=""
      onPick={onPick}
      {...(onPicked === undefined ? {} : { onPicked })}
    >
      {children}
    </ClientPicker>
  )
}

export function AddFilesButton({
  hasClient,
  busy,
  onPick,
  onOpen,
}: {
  readonly hasClient: boolean
  readonly busy: boolean
  readonly onPick: (clientId: string) => void
  readonly onOpen: () => void
}): JSX.Element {
  const button = (
    <Button
      type="button"
      size="sm"
      disabled={busy}
      data-slot-name="library-add"
      {...(hasClient ? { onClick: onOpen } : {})}
    >
      <PlusIcon aria-hidden="true" />
      Añadir
    </Button>
  )
  return hasClient ? (
    button
  ) : (
    <PickClient onPick={onPick} onPicked={onOpen}>
      {button}
    </PickClient>
  )
}

function Notice({ children }: { readonly children: ReactNode }): JSX.Element {
  return (
    <div className="flex flex-none items-center gap-3 rounded-xl border border-line-2 bg-surface-card px-4 py-3 text-sm">
      {children}
    </div>
  )
}

export function PendingFiles({
  count,
  onPick,
  onCancel,
}: {
  readonly count: number
  readonly onPick: (clientId: string) => void
  readonly onCancel: () => void
}): JSX.Element {
  return (
    <Notice>
      <span role="status" className="min-w-0 flex-1">
        {count === 1
          ? "Elige de qué cliente es el archivo."
          : `Elige de qué cliente son los ${count} archivos.`}
      </span>
      <PickClient
        onPick={(id) => {
          if (id !== NO_CLIENT) onPick(id)
        }}
      >
        <Button type="button" variant="secondary" size="sm">
          Elegir cliente
        </Button>
      </PickClient>
      <Button type="button" size="sm" variant="outline" onClick={onCancel}>
        Cancelar
      </Button>
    </Notice>
  )
}

export function progressText({ state, done, total, failures, progress }: ImportRun): string {
  if (state === "busy") {
    const at = `${Math.min(done + 1, total)} de ${total}`
    if (progress === undefined) return `Añadiendo ${at}…`
    return progress.stage === "waiting"
      ? `Añadiendo ${at}: en espera de otra conversión…`
      : `Añadiendo ${at}: convirtiendo el archivo…`
  }
  const added = done - failures.length
  const result =
    added === 0
      ? "No se añadió ningún archivo."
      : added === 1
        ? "Se añadió 1 archivo."
        : `Se añadieron ${added} archivos.`
  return state === "cancelled" ? `Cancelado. ${result}` : result
}

export function ImportProgress({
  run,
  onCancel,
  onDismiss,
}: {
  readonly run: ImportRun
  readonly onCancel: () => void
  readonly onDismiss: () => void
}): JSX.Element {
  return (
    <Notice>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span role="status">{progressText(run)}</span>
        {run.state === "busy" && run.progress?.stage === "converting" ? (
          <span className="flex items-center gap-3">
            <Progress
              value={run.progress.percent}
              aria-label="Progreso de la conversión"
              className="h-1 flex-1"
            />
            <span className="w-10 flex-none text-right tabular-nums">{`${run.progress.percent} %`}</span>
          </span>
        ) : null}
        {run.failures.length === 0 ? null : (
          <ul role="alert" className="m-0 flex list-none flex-col gap-1 p-0 text-[#FCA5A5]">
            {run.failures.map(({ name, message }, index) => (
              <li key={`${String(index)}:${name}`} className="break-words">
                {`${name}: ${message}`}
              </li>
            ))}
          </ul>
        )}
        {run.failures.some(({ code }) => code === "converter_missing") ? (
          <VideoSettingsButton />
        ) : null}
      </div>
      {run.state === "busy" ? (
        <Button type="button" variant="outline" size="sm" onClick={onCancel} className="self-start">
          Cancelar
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Cerrar el aviso"
          onClick={onDismiss}
          className="self-start"
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </Notice>
  )
}

export function ImportHint(): JSX.Element {
  const { imageBytes, videoBytes, audioBytes } = LIBRARY_LIMITS
  return (
    <p className="m-0 flex-none text-xs text-(--ink-200)">
      {`Arrastra aquí fotos PNG, JPEG, WebP o HEIC (hasta ${imageBytes / MEGABYTE} MB), vídeos MP4 o MOV (hasta ${videoBytes / MEGABYTE} MB) y audios MP3, M4A o WAV (hasta ${audioBytes / MEGABYTE} MB). Aivora guarda una copia sin la ubicación. En vídeos de drones y cámaras de acción puede quedar dentro de la grabación.`}
    </p>
  )
}

function focusOnMount(element: HTMLElement | null): void {
  element?.focus()
}

export function DeleteImport({
  entry,
  onRemove,
}: {
  readonly entry: ImportedFile
  readonly onRemove: Library["remove"]
}): JSX.Element {
  const [step, setStep] = useState<"idle" | "ask" | "used">("idle")
  const [message, setMessage] = useState<string>()
  const [busy, setBusy] = useState(false)

  const remove = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const outcome = await onRemove(entry, step === "used")
    setBusy(false)
    if (outcome.ok) return
    setMessage(outcome.message)
    if (outcome.code === "in_use") setStep("used")
  }

  if (step === "idle") {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setStep("ask")}
        className="self-start text-danger"
      >
        Borrar de la biblioteca
      </Button>
    )
  }
  return (
    <section aria-label="Borrar de la biblioteca" className="flex flex-col gap-2">
      <p role="alert" className="m-0 text-sm">
        {message ??
          (entry.from === undefined
            ? "¿Borrar la copia de Aivora? El archivo original de tu equipo no se toca."
            : "¿Borrar este vídeo editado? El vídeo del que viene no se toca.")}
      </p>
      <div className="flex gap-2">
        <Button
          key={step}
          ref={focusOnMount}
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setStep("idle")
            setMessage(undefined)
          }}
        >
          Cancelar
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={busy}
          onClick={() => void remove()}
          className="text-danger aria-disabled:opacity-50"
        >
          {busy ? "Borrando…" : step === "used" ? "Borrar de todas formas" : "Borrar"}
        </Button>
      </div>
    </section>
  )
}
