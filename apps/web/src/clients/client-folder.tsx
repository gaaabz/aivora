import type { Client, ClientFolderBridge, ClientFolderStatus } from "@aivora/contracts"
import { FolderOpen } from "lucide-react"
import { type JSX, useCallback, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { isRemote } from "@/remote/only-on-computer"

import { FIELD_CLASS, Field, FormError } from "./client-fields"
import { useClients } from "./clients-context"

const POLL_MS = 5000
const MEGABYTE = 1024 * 1024
const UNREACHABLE = "No se pudo consultar la carpeta del cliente."

export function readFolderBridge(): ClientFolderBridge | undefined {
  const { aivora } = globalThis as { aivora?: Partial<ClientFolderBridge> }
  return typeof aivora?.openClientFolder === "function" && !isRemote()
    ? (aivora as ClientFolderBridge)
    : undefined
}

export function sizeLabel(bytes: number): string {
  const [size, unit] =
    bytes < 1024 * MEGABYTE ? [bytes / MEGABYTE, "MB"] : [bytes / MEGABYTE / 1024, "GB"]
  if (size < 0.1) return "menos de 0,1 MB"
  return `${size.toLocaleString("es", { maximumFractionDigits: 1 })} ${unit}`
}

export function offerText({
  folder,
  files,
  bytes,
}: Extract<ClientFolderStatus, { state: "offer" }>): string {
  const place = folder === undefined ? "una carpeta nueva en Documentos" : "esta carpeta"
  const existing =
    files === 0
      ? "Todavía no hay nada que copiar."
      : `Ahora ${files === 1 ? "se copiaría 1 archivo" : `se copiarían ${files} archivos`} y ${files === 1 ? "ocuparía" : "ocuparían"} ${sizeLabel(bytes)}.`
  return `Aivora puede guardar en ${place} una copia de lo que crea para este cliente. ${existing} Hasta que lo aceptes no escribe nada.`
}

async function openFolder(clientId: string, pieceId?: string): Promise<string | undefined> {
  try {
    const outcome = await readFolderBridge()?.openClientFolder(clientId, pieceId)
    return outcome === undefined || outcome.ok ? undefined : outcome.message
  } catch {
    return UNREACHABLE
  }
}

export interface ClientFolder {
  readonly status: ClientFolderStatus | undefined
  readonly notice: string | undefined
  readonly open: () => Promise<void>
  readonly fill: () => Promise<void>
}

export function useClientFolder({ id, folder }: Client): ClientFolder {
  const { reload } = useClients()
  const [status, setStatus] = useState<ClientFolderStatus>()
  const [failure, setFailure] = useState<string>()

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new folder has another status
  useEffect(() => {
    const bridge = readFolderBridge()
    if (bridge === undefined) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    setFailure(undefined)
    const ask = async (): Promise<void> => {
      const outcome = await bridge.clientFolder(id).catch(() => undefined)
      if (!current) return
      if (outcome?.ok === true) setStatus(outcome.status)
      if (outcome?.ok !== true || outcome.status.state === "on") {
        timer = setTimeout(() => void ask(), POLL_MS)
      }
    }
    void ask()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [id, folder, status?.state])

  const open = useCallback(async () => setFailure(await openFolder(id)), [id])
  const fill = useCallback(async () => {
    const outcome = await readFolderBridge()
      ?.fillClientFolder(id)
      .catch(() => undefined)
    setFailure(outcome?.ok === true ? undefined : (outcome?.message ?? UNREACHABLE))
    if (outcome?.ok !== true) return
    setStatus(outcome.status)
    reload()
  }, [id, reload])
  const notice = failure ?? (status?.state === "on" ? status.notice : undefined)
  return { status, notice, open, fill }
}

export function ClientFolderField({
  client,
  value,
  onChange,
}: {
  readonly client: Client
  readonly value: string
  readonly onChange: (folder: string) => void
}): JSX.Element {
  const { status, notice, open, fill } = useClientFolder(client)
  const [filling, setFilling] = useState(false)
  const local = readFolderBridge()
  const saved = value === (client.folder ?? "")
  const choose = async (): Promise<void> => {
    const chosen = await local?.chooseFolder().catch(() => null)
    if (typeof chosen === "string") onChange(chosen)
  }
  const accept = async (): Promise<void> => {
    setFilling(true)
    await fill()
    setFilling(false)
  }
  return (
    <Field id="client-folder" label="Carpeta">
      <Input
        id="client-folder"
        value={value}
        readOnly={isRemote()}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Ruta completa de una carpeta que ya exista"
        spellCheck={false}
        className={`${FIELD_CLASS} font-mono`}
      />
      {isRemote() ? (
        <p className="m-0 text-xs text-(--ink-250)">
          La carpeta solo se puede elegir y abrir en la PC donde corre Aivora.
        </p>
      ) : null}
      {local === undefined ? null : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => void choose()}>
            Elegir carpeta…
          </Button>
          {client.folder === undefined || !saved ? null : (
            <Button type="button" variant="outline" size="sm" onClick={() => void open()}>
              <FolderOpen aria-hidden="true" />
              Abrir carpeta
            </Button>
          )}
        </div>
      )}
      {notice === undefined ? null : <FormError>{notice}</FormError>}
      {status?.state === "offer" && saved ? (
        <div className="flex flex-col items-start gap-2 text-xs text-(--ink-200)">
          <p className="m-0">{offerText(status)}</p>
          <Button type="button" size="sm" disabled={filling} onClick={() => void accept()}>
            {client.folder === undefined ? "Crear y llenar la carpeta" : "Llenar la carpeta"}
          </Button>
        </div>
      ) : null}
      {status?.state === "on" && saved && notice === undefined ? (
        <p role="status" className="m-0 text-xs text-(--ink-250)">
          {status.pending
            ? "Copiando archivos a la carpeta…"
            : "Aivora guarda aquí una copia de lo que crea. Lo que cambies en la carpeta no se sobrescribe."}
        </p>
      ) : null}
    </Field>
  )
}

export function OpenPieceFolder({
  clientId,
  pieceId,
}: {
  readonly clientId: string
  readonly pieceId: string
}): JSX.Element | null {
  const { clients } = useClients()
  const [failure, setFailure] = useState<string>()
  const folder = clients.find(({ id }) => id === clientId)?.folder
  if (folder === undefined || readFolderBridge() === undefined) return null
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void openFolder(clientId, pieceId).then(setFailure)}
      >
        <FolderOpen aria-hidden="true" />
        Abrir carpeta
      </Button>
      {failure === undefined ? null : <FormError>{failure}</FormError>}
    </div>
  )
}
