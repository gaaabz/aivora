import { MusicIcon, VideoIcon, XIcon } from "lucide-react"
import { type DragEvent, type JSX, useEffect, useMemo, useRef, useState } from "react"

import { LotesNotice } from "@/calendario/unscheduled-pieces"
import { useLiveChat } from "@/chat/live-chat"
import { useNewChat } from "@/chat/new-chat-context"
import { ActiveClientFilter } from "@/clients/active-client-filter"
import { useClients } from "@/clients/clients-context"
import { ClientsNotice } from "@/clients/clients-notice"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useActiveConversation } from "@/layout/conversation-context"
import { useActiveView } from "@/layout/view-context"
import { cn } from "@/lib/utils"
import { useLotes } from "@/lotes/lotes-context"
import { useImage } from "@/media/piece-image"

import { LibraryDetail } from "./library-detail"
import {
  AddFilesButton,
  IMPORT_TYPES,
  ImportHint,
  ImportProgress,
  PendingFiles,
} from "./library-import"
import {
  durationLabel,
  filterItems,
  importedLabel,
  itemTitle,
  type LibraryItem,
  libraryItems,
  originThreadId,
  TYPE_FILTERS,
  type TypeFilter,
  typeLabel,
} from "./library-model"
import { useLibrary } from "./use-library"
import { useNear } from "./use-near"

function ImageThumb({ item: { clientId, file } }: { readonly item: LibraryItem }): JSX.Element {
  const image = useImage(clientId, file.id, file.mime)
  if (image.status === "ready") {
    return <img src={image.src} alt="" className="size-full object-contain" />
  }
  return image.status === "error" ? (
    <span className="px-3 text-xs whitespace-normal">{image.message}</span>
  ) : (
    <span aria-hidden="true" className="text-xs">
      Cargando…
    </span>
  )
}

function LibraryTile({
  item,
  clientName,
  onOpen,
}: {
  readonly item: LibraryItem
  readonly clientName: string
  readonly onOpen: (opener: HTMLElement) => void
}): JSX.Element {
  const { file, imported } = item
  const { ref: tile, near } = useNear<HTMLLIElement>("library-scroll")
  return (
    <li ref={tile} data-slot-name="library-item">
      <Button
        type="button"
        variant="ghost"
        aria-haspopup="dialog"
        onClick={(event) => onOpen(event.currentTarget)}
        className="h-auto w-full flex-col items-stretch gap-2 rounded-xl border border-line-1 p-2 text-left"
      >
        <span className="relative flex h-44 items-center justify-center overflow-hidden rounded-lg bg-surface-media text-(--ink-250)">
          {file.type === "audio" ? (
            <MusicIcon aria-hidden="true" strokeWidth={1.7} className="size-6" />
          ) : file.type === "video" ? (
            <VideoIcon aria-hidden="true" strokeWidth={1.7} className="size-6" />
          ) : near ? (
            <ImageThumb item={item} />
          ) : null}
          {imported === undefined ? null : (
            <Badge variant="secondary" className="absolute top-2 left-2 border-line-3">
              {importedLabel(imported)}
            </Badge>
          )}
        </span>
        <span className="truncate text-sm">{itemTitle(item)}</span>
        <span className="truncate text-xs text-(--ink-250)">
          {[
            typeLabel(file),
            ...(file.durationMs === undefined ? [] : [durationLabel(file.durationMs)]),
            clientName,
          ].join(" · ")}
        </span>
      </Button>
    </li>
  )
}

export interface LibraryViewProps {
  readonly onOpenPiece: (pieceId: string) => void
}

export function LibraryView({ onOpenPiece }: LibraryViewProps): JSX.Element {
  const directory = useClients()
  const state = useLotes()
  const { lotes, pieces, status, reload, change } = state
  const { threads } = useLiveChat()
  const { setActiveConversationId } = useActiveConversation()
  const { setView } = useActiveView()
  const { filter, setFilter } = useNewChat()
  const library = useLibrary()
  const [type, setType] = useState<TypeFilter>("all")
  const [openKey, setOpenKey] = useState<string>()
  const opener = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<readonly File[]>([])
  const [dropping, setDropping] = useState(false)
  useEffect(() => {
    void reload()
  }, [reload])

  const items = useMemo(() => libraryItems(pieces, library.files), [pieces, library.files])
  const shown = filterItems(items, filter, type)
  const open = items.find(({ key }) => key === openKey)
  const clientName = (id: string): string =>
    directory.clients.find((client) => client.id === id)?.name ?? "Cliente desconocido"
  const target = directory.clients.find(({ id }) => id === filter)?.id
  const busy = library.run?.state === "busy"

  const receive = (files: readonly File[]): void => {
    if (busy || files.length === 0) return
    if (target === undefined) setPending(files)
    else void library.add(target, files)
  }
  const drag = (event: DragEvent, over: boolean): void => {
    if (!event.dataTransfer.types.includes("Files")) return
    event.preventDefault()
    setDropping(over && !busy)
  }

  return (
    <section
      aria-label="Biblioteca de gráficas"
      className={cn(
        "flex min-h-0 flex-1 flex-col",
        dropping && "outline-2 -outline-offset-4 outline-brand outline-dashed",
      )}
      data-slot-name="library"
      onDragOver={(event) => drag(event, true)}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) drag(event, false)
      }}
      onDrop={(event) => {
        drag(event, false)
        receive([...event.dataTransfer.files])
      }}
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={IMPORT_TYPES}
        aria-label="Archivos para la biblioteca"
        onChange={(event) => {
          receive([...(event.currentTarget.files ?? [])])
          event.currentTarget.value = ""
        }}
      />
      <div className="flex h-14 flex-none items-center gap-3 border-b border-white/[0.04] pr-4 pl-6">
        <h1 className="m-0 text-lg font-semibold">Gráficas</h1>
        <ActiveClientFilter />
        <div className="flex-1" />
        <ToggleGroup
          type="single"
          value={type}
          onValueChange={(value) => {
            const next = TYPE_FILTERS.find(({ id }) => id === value)
            if (next !== undefined) setType(next.id)
          }}
          aria-label="Tipo de archivo"
          className="gap-1 rounded-lg border border-white/[0.06] bg-surface-block p-1"
        >
          {TYPE_FILTERS.map(({ id, label }) => (
            <ToggleGroupItem
              key={id}
              value={id}
              className="h-8 rounded-md px-3 text-sm text-muted-foreground data-[state=on]:bg-surface-selected data-[state=on]:text-foreground data-[spacing=0]:first:rounded-md data-[spacing=0]:last:rounded-md"
            >
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <AddFilesButton
          hasClient={target !== undefined}
          busy={busy}
          onPick={setFilter}
          onOpen={() => input.current?.click()}
        />
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto pt-4 pr-4 pb-5 pl-6"
        data-slot-name="library-scroll"
      >
        <ImportHint />
        {pending.length === 0 ? null : (
          <PendingFiles
            count={pending.length}
            onCancel={() => setPending([])}
            onPick={(clientId) => {
              setFilter(clientId)
              setPending([])
              void library.add(clientId, pending)
            }}
          />
        )}
        {library.run === undefined ? null : (
          <ImportProgress run={library.run} onCancel={library.cancel} onDismiss={library.dismiss} />
        )}
        {library.status === "error" ? (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm text-[#FCA5A5]">
            <span>{library.error}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void library.reload()}>
              Reintentar
            </Button>
          </div>
        ) : null}
        {directory.status === "error" ? <ClientsNotice {...directory} /> : null}
        {status === "ready" ? null : <LotesNotice {...state} />}
        {status === "ready" && shown.length === 0 ? (
          <div
            role="status"
            data-slot-name="library-empty"
            className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground"
          >
            <span className="text-base font-semibold text-foreground">
              {items.length === 0 ? "Todavía no hay gráficas" : "Nada con estos filtros"}
            </span>
            <p className="m-0">
              {items.length === 0
                ? "Añade fotos, logos, vídeos o música del cliente, o pide en el chat una imagen para una pieza."
                : "Elige otro cliente u otro tipo de archivo."}
            </p>
          </div>
        ) : null}
        {shown.length === 0 ? null : (
          <ul
            aria-label="Archivos"
            className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(224px,1fr))] gap-4 p-0"
          >
            {shown.map((item) => (
              <LibraryTile
                key={item.key}
                item={item}
                clientName={clientName(item.clientId)}
                onOpen={(element) => {
                  opener.current = element
                  setOpenKey(item.key)
                }}
              />
            ))}
          </ul>
        )}
      </div>
      <Dialog
        open={open !== undefined}
        onOpenChange={(next) => {
          if (!next) setOpenKey(undefined)
        }}
      >
        <DialogContent
          showCloseButton={false}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const back = opener.current?.isConnected
              ? opener.current
              : document.querySelector<HTMLElement>("[data-slot-name=library-add]")
            back?.focus()
          }}
          className="flex max-h-[85vh] w-[min(1040px,calc(100vw-2rem))] flex-col border-white/10 bg-[#101012] text-[#EDEDEF] sm:max-w-none"
        >
          <div className="flex flex-none items-center justify-between">
            <DialogTitle>{open === undefined ? "" : typeLabel(open.file)}</DialogTitle>
            <DialogDescription className="sr-only">
              Archivo ampliado, sus piezas y la conversación donde se creó
            </DialogDescription>
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Cerrar">
                <XIcon aria-hidden="true" />
              </Button>
            </DialogClose>
          </div>
          {open === undefined ? null : (
            <LibraryDetail
              item={open}
              clientName={clientName(open.clientId)}
              pieces={pieces}
              threadId={originThreadId(open, lotes)}
              threads={threads}
              onChange={change}
              onRemove={library.remove}
              onOpenPiece={onOpenPiece}
              onOpenConversation={(threadId) => {
                setActiveConversationId(threadId)
                setView("chat")
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}
