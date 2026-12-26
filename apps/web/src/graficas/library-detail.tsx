import type {
  AudioFile,
  Piece,
  PieceMediaFile,
  SessionThreadSummary,
  WebOrigin,
} from "@aivora/contracts"
import { type JSX, useId, useState } from "react"

import { pieceName, STATUS_LABELS } from "@/chat/live-lote-model"
import { savingNote } from "@/chat/lote-panel"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import type { ChangeLote } from "@/lotes/lotes-store"
import { PieceImage, useImage } from "@/media/piece-image"

import { DeleteImport } from "./library-import"
import {
  durationLabel,
  importedLabel,
  itemTitle,
  type LibraryItem,
  piecesFor,
  pieceTitle,
  placeInPiece,
  sourcesLabel,
} from "./library-model"
import type { Library } from "./use-library"

const HEADING = "m-0 text-sm font-semibold text-foreground"

function AudioPlayer({
  clientId,
  file,
  name,
}: {
  readonly clientId: string
  readonly file: AudioFile
  readonly name: string
}): JSX.Element {
  const audio = useImage(clientId, file.id, file.mime)
  if (audio.status === "error") return <span role="alert">{audio.message}</span>
  if (audio.status === "loading") return <span role="status">Cargando audio…</span>
  return (
    // biome-ignore lint/a11y/useMediaCaption: stored audios carry no caption file
    <audio
      data-slot-name="library-audio"
      src={audio.src}
      aria-label={name}
      controls
      className="w-full"
    />
  )
}

function WebSource({ web }: { readonly web: WebOrigin }): JSX.Element {
  return (
    <div
      data-slot-name="library-web-source"
      className="flex flex-col gap-1 text-xs text-(--ink-250)"
    >
      {[
        { label: "Página", url: web.page },
        { label: "Imagen", url: web.image },
      ].map(({ label, url }) =>
        url === undefined ? null : (
          <p key={label} className="m-0 break-all">
            {`${label}: `}
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="text-info-soft underline underline-offset-4"
            >
              {url}
            </a>
          </p>
        ),
      )}
      <p className="m-0">
        Si no es una web del cliente, confirma el permiso de uso antes de publicarla.
      </p>
    </div>
  )
}

function ReuseForm({
  item,
  file,
  pieces,
  onChange,
}: {
  readonly item: LibraryItem
  readonly file: PieceMediaFile
  readonly pieces: readonly Piece[]
  readonly onChange: ChangeLote
}): JSX.Element {
  const id = useId()
  const [targetId, setTargetId] = useState("")
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ readonly failed: boolean; readonly text: string }>()
  const candidates = piecesFor(item, pieces)
  const target = candidates.find((piece) => piece.id === targetId)
  const note = target === undefined ? undefined : savingNote(target)
  const blocked = busy || target === undefined

  const place = async (): Promise<void> => {
    if (blocked) return
    setBusy(true)
    setNotice(undefined)
    const problem = await placeInPiece(onChange, target, file)
    setNotice(
      problem === undefined
        ? { failed: false, text: `Añadido a ${pieceName(target)}: ${pieceTitle(target)}.` }
        : { failed: true, text: problem },
    )
    if (problem === undefined) setTargetId("")
    setBusy(false)
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className={HEADING}>
        Usar en otra pieza de este cliente
      </h3>
      {candidates.length === 0 ? (
        <p className="m-0 text-xs text-(--ink-250)">
          No hay otra pieza sin publicar con un formato adecuado para este archivo.
        </p>
      ) : (
        <>
          <Select value={target?.id ?? ""} onValueChange={setTargetId} disabled={busy}>
            <SelectTrigger size="sm" aria-labelledby={`${id}-title`} className="w-full min-w-0">
              <SelectValue placeholder="Elige una pieza" />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-[420px]">
              {candidates.map((piece) => (
                <SelectItem key={piece.id} value={piece.id}>
                  {`${pieceName(piece)} · ${STATUS_LABELS[piece.status]} · ${pieceTitle(piece)}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id={`${id}-note`} role="status" className="m-0 text-sm text-[#FBBF24] empty:hidden">
            {note}
          </p>
          <Button
            type="button"
            size="sm"
            aria-disabled={blocked}
            aria-describedby={`${id}-note`}
            onClick={() => void place()}
            className="self-start aria-disabled:opacity-50"
          >
            {busy ? "Guardando…" : "Usar en esta pieza"}
          </Button>
        </>
      )}
      <p
        aria-live="polite"
        className={cn("m-0 text-sm", notice?.failed ? "text-danger" : "text-success")}
      >
        {notice?.text}
      </p>
    </section>
  )
}

export interface LibraryDetailProps {
  readonly item: LibraryItem
  readonly clientName: string
  readonly pieces: readonly Piece[]
  readonly threadId: string | undefined
  readonly threads: readonly SessionThreadSummary[] | undefined
  readonly onChange: ChangeLote
  readonly onRemove: Library["remove"]
  readonly onOpenPiece: (pieceId: string) => void
  readonly onOpenConversation: (threadId: string) => void
}

export function LibraryDetail({
  item,
  clientName,
  pieces,
  threadId,
  threads,
  onChange,
  onRemove,
  onOpenPiece,
  onOpenConversation,
}: LibraryDetailProps): JSX.Element {
  const { file, clientId, imported, uses } = item
  const recreation = imported?.recreates !== undefined
  const thread = threads?.find(({ id }) => id === threadId)
  const reachable = threadId !== undefined && (threads === undefined || thread !== undefined)
  return (
    <div data-slot-name="library-detail" className="flex min-h-0 flex-1 gap-5">
      <div className="flex min-w-0 flex-1 items-center justify-center rounded-xl border border-line-subtle bg-surface-media p-3">
        {file.type === "audio" ? (
          <AudioPlayer clientId={clientId} file={file} name={itemTitle(item)} />
        ) : (
          <PieceImage
            clientId={clientId}
            file={file}
            alt={`${file.type === "image" ? "Imagen ampliada" : "Vídeo ampliado"} de ${clientName}`}
            className="max-h-[65vh]"
          />
        )}
      </div>
      <div className="flex w-80 flex-none flex-col gap-4 overflow-y-auto">
        {imported === undefined ? null : <p className="m-0 text-sm break-words">{imported.name}</p>}
        <p className="m-0 text-xs text-(--ink-250)">
          {[
            ...(imported === undefined ? [] : [importedLabel(imported)]),
            clientName,
            ...(file.type === "audio" ? [] : [`${file.width} × ${file.height}`]),
            ...(file.durationMs === undefined ? [] : [durationLabel(file.durationMs)]),
          ].join(" · ")}
        </p>
        {imported?.from === undefined ? null : (
          <p data-slot-name="library-sources" className="m-0 text-xs break-words text-(--ink-250)">
            {sourcesLabel(imported.from)}
          </p>
        )}
        {imported?.web === undefined ? null : <WebSource web={imported.web} />}
        {file.type === "audio" ? (
          <p className="m-0 text-sm">
            Pide en el chat que lo ponga en un vídeo. Para publicarlo, necesitas permiso para usar
            esa música.
          </p>
        ) : recreation ? (
          <p className="m-0 text-sm text-(--ink-150)">
            Se hizo para comprobar la marca. No entra en piezas ni se publica.
          </p>
        ) : (
          <section className="flex flex-col gap-2">
            <h3 className={HEADING}>{uses.length === 1 ? "Pieza" : "Piezas"}</h3>
            {uses.length === 0 ? (
              <p className="m-0 text-xs text-(--ink-250)">
                Ninguna pieza lo muestra tal cual. Puede estar dentro de un diseño.
              </p>
            ) : null}
            <ul className="m-0 flex list-none flex-col gap-2 p-0 empty:hidden">
              {uses.map(({ piece, current }) => (
                <li key={piece.id}>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenPiece(piece.id)}
                    className="h-auto w-full flex-col items-start gap-1 px-3 py-2 text-left"
                  >
                    <span className="w-full truncate text-sm">{pieceTitle(piece)}</span>
                    <span className="text-xs text-(--ink-250)">
                      {`${pieceName(piece)} · ${STATUS_LABELS[piece.status]}${current ? "" : " · Versión anterior"}`}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {imported === undefined ? (
          <section className="flex flex-col gap-2">
            <h3 className={HEADING}>Conversación donde se creó</h3>
            {reachable ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenConversation(threadId)}
                className="w-full justify-start"
              >
                <span className="truncate">{thread?.title || "Abrir la conversación"}</span>
              </Button>
            ) : (
              <p className="m-0 text-xs text-(--ink-250)">
                {threadId === undefined
                  ? "Este archivo no viene de una conversación."
                  : "La conversación ya no está disponible."}
              </p>
            )}
          </section>
        ) : null}
        {recreation || file.type === "audio" ? null : (
          <ReuseForm item={item} file={file} pieces={pieces} onChange={onChange} />
        )}
        {imported === undefined ? null : (
          <DeleteImport key={item.key} entry={imported} onRemove={onRemove} />
        )}
      </div>
    </div>
  )
}
