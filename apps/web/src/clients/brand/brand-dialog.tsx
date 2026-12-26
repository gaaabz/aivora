import type { Client } from "@aivora/contracts"
import { Palette, X } from "lucide-react"
import { type JSX, useEffect } from "react"

import { useClients } from "@/clients/clients-context"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { checkDraft, correctDraft, learnDraft } from "./brand-model"
import {
  addBrandFont,
  changeBrand,
  loadBrand,
  offerFiles,
  openBrand,
  useBrand,
  useBrands,
} from "./brand-store"
import { BrandView } from "./brand-view"

export type StartBrandChat = (clientId: string, draft: string) => void

export function BrandButton({
  client,
  onOpen,
}: {
  readonly client: Pick<Client, "id" | "name">
  readonly onOpen?: () => void
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Marca de ${client.name}`}
      onClick={() => {
        onOpen?.()
        openBrand(client.id)
      }}
    >
      <Palette aria-hidden="true" className="size-4" />
      Marca
    </Button>
  )
}

function BrandBody({
  client,
  onChat,
}: {
  readonly client: Client
  readonly onChat: StartBrandChat
}): JSX.Element {
  const { id, name } = client
  const { sheet, busy, message } = useBrand(id)
  useEffect(() => {
    const reload = (): void => void loadBrand(id)
    reload()
    window.addEventListener("focus", reload)
    return () => window.removeEventListener("focus", reload)
  }, [id])
  const chat = (files: readonly File[]): void => {
    const known = (sheet?.items.length ?? 0) + (sheet?.proposals.length ?? 0) > 0
    offerFiles(files)
    openBrand(null)
    onChat(
      id,
      known && files.length === 0 ? correctDraft(name) : learnDraft(name, files.length > 0),
    )
  }
  return (
    <>
      {message === undefined ? null : (
        <div role="alert" className="flex items-center gap-3 text-danger">
          <span className="flex-1">{message}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadBrand(id)}>
            Reintentar
          </Button>
        </div>
      )}
      {sheet === undefined ? (
        busy ? (
          <p role="status" className="m-0 text-(--ink-200)">
            Cargando la marca…
          </p>
        ) : null
      ) : (
        <BrandView
          name={name}
          sheet={sheet}
          busy={busy}
          act={(action) => changeBrand(id, action)}
          onTalk={() => chat([])}
          onCheck={() => {
            openBrand(null)
            onChat(id, checkDraft(name))
          }}
          onFiles={chat}
          onFont={(file) => void addBrandFont(id, file)}
        />
      )}
    </>
  )
}

export function BrandDialog({ onChat }: { readonly onChat: StartBrandChat }): JSX.Element {
  const { open } = useBrands()
  const { clients } = useClients()
  const client = clients.find(({ id }) => id === open)
  return (
    <Dialog
      open={client !== undefined}
      onOpenChange={(shown) => {
        if (!shown) openBrand(null)
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex h-[88vh] w-[min(1000px,calc(100vw-2rem))] max-w-none flex-col gap-4 rounded-2xl border-line-2 bg-surface-block p-0 sm:max-w-none"
      >
        <DialogHeader className="flex-none border-b border-line-1 py-4 pr-16 pl-6">
          <DialogTitle className="text-xl">{`Marca de ${client?.name ?? ""}`}</DialogTitle>
          <DialogDescription className="text-sm text-(--ink-150)">
            Así lo hace normalmente. Lo que pidas en el chat siempre manda.
          </DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Cerrar"
            className="absolute top-4 right-4 size-8 text-(--ink-200)"
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </DialogClose>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6">
          {client === undefined ? null : (
            <BrandBody key={client.id} client={client} onChat={onChat} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
