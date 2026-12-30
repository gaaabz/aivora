import { CLIENT_LIMITS, type Client, type ClientDraft, parseClientDraft } from "@aivora/contracts"
import type { FormEvent, JSX } from "react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ClientMemory } from "@/memory/client-memory"
import { isRemote, OnlyOnComputer } from "@/remote/only-on-computer"
import { ProviderAccentColorPicker } from "@/settings/panes/provider-accent-color-picker"

import { BrandButton } from "./brand/brand-dialog"
import { ClientBrowser } from "./client-browser"
import { initialsOf } from "./clients-store"

const DEFAULT_COLOR = "#F2703A"
const LABEL_CLASS = "text-sm font-medium text-[#EDEDEF]"
const FIELD_CLASS = "rounded-lg border-white/10 bg-[#141416] px-3 text-sm text-[#EDEDEF]"

export type SaveClient = (draft: ClientDraft) => Promise<string | undefined>

export async function submitClient(
  draft: ClientDraft,
  onSave: SaveClient,
): Promise<string | undefined> {
  const parsed = parseClientDraft(draft)
  return parsed.ok ? onSave(parsed.value) : parsed.error
}

export interface ClientFormProps {
  readonly client?: Client
  readonly onSave: SaveClient
  readonly onClose: () => void
}

export function ClientForm({ client, onSave, onClose }: ClientFormProps): JSX.Element {
  const [name, setName] = useState(client?.name ?? "")
  const [ownInitials, setOwnInitials] = useState(client?.initials)
  const [color, setColor] = useState(client?.color ?? DEFAULT_COLOR)
  const [brandNotes, setBrandNotes] = useState(client?.brandNotes ?? "")
  const [folder, setFolder] = useState(client?.folder ?? "")
  const [facebookAccount, setFacebookAccount] = useState(
    client?.metaPageName ?? client?.facebookAccount ?? "",
  )
  const [unlinked, setUnlinked] = useState(false)
  const linkedPage = unlinked ? undefined : client?.metaPageName
  const [instagramAccount, setInstagramAccount] = useState(client?.instagramAccount ?? "")
  const [error, setError] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const initials = ownInitials ?? initialsOf(name)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    const failure = await submitClient(
      {
        ...(client === undefined ? {} : { id: client.id }),
        name,
        initials,
        color,
        brandNotes,
        folder,
        facebookAccount,
        instagramAccount,
        ...(unlinked ? { unlinkMetaPage: true } : {}),
      },
      onSave,
    )
    setSaving(false)
    setError(failure)
    if (failure === undefined) onClose()
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-4"
      data-slot-name="client-form"
    >
      <div className="flex gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <label htmlFor="client-name" className={LABEL_CLASS}>
            Nombre
          </label>
          <Input
            id="client-name"
            value={name}
            maxLength={CLIENT_LIMITS.nameLength}
            onChange={(event) => setName(event.target.value)}
            className={FIELD_CLASS}
          />
        </div>
        <div className="flex w-20 flex-col gap-2">
          <label htmlFor="client-initials" className={LABEL_CLASS}>
            Iniciales
          </label>
          <Input
            id="client-initials"
            value={initials}
            maxLength={CLIENT_LIMITS.initialsLength}
            onChange={(event) => setOwnInitials(event.target.value)}
            className={FIELD_CLASS}
          />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <span className={LABEL_CLASS}>Color</span>
        <ProviderAccentColorPicker
          value={color}
          required
          onChange={(next) => setColor(next ?? DEFAULT_COLOR)}
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="client-notes" className={LABEL_CLASS}>
          Notas de marca
        </label>
        <Textarea
          id="client-notes"
          value={brandNotes}
          maxLength={CLIENT_LIMITS.brandNotesLength}
          onChange={(event) => setBrandNotes(event.target.value)}
          placeholder="Tono, público, qué evitar…"
          className={`${FIELD_CLASS} max-h-60 min-h-28`}
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="client-folder" className={LABEL_CLASS}>
          Carpeta (opcional)
        </label>
        <Input
          id="client-folder"
          value={folder}
          onChange={(event) => setFolder(event.target.value)}
          placeholder="Ruta completa de una carpeta que ya exista"
          spellCheck={false}
          className={`${FIELD_CLASS} font-mono`}
        />
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <label htmlFor="client-facebook" className={LABEL_CLASS}>
              {linkedPage === undefined
                ? "Página de Facebook (opcional)"
                : "Página de Meta vinculada"}
            </label>
            <Input
              id="client-facebook"
              value={facebookAccount}
              readOnly={linkedPage !== undefined}
              maxLength={CLIENT_LIMITS.accountLength}
              onChange={(event) => setFacebookAccount(event.target.value)}
              placeholder="Nombre de la página"
              aria-describedby="client-accounts-note"
              className={FIELD_CLASS}
            />
            {linkedPage === undefined ? null : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => setUnlinked(true)}
              >
                Cambiar o quitar
              </Button>
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <label htmlFor="client-instagram" className={LABEL_CLASS}>
              Cuenta de Instagram (opcional)
            </label>
            <Input
              id="client-instagram"
              value={instagramAccount}
              maxLength={CLIENT_LIMITS.accountLength}
              onChange={(event) => setInstagramAccount(event.target.value)}
              placeholder="@usuario"
              spellCheck={false}
              aria-describedby="client-accounts-note"
              className={FIELD_CLASS}
            />
          </div>
        </div>
        <p id="client-accounts-note" className="m-0 text-[#A1A1AA] text-xs">
          {unlinked
            ? "Al guardar se quita la página vinculada. La próxima vez que publiques, Aivora te pedirá elegir otra en Meta."
            : "Escríbelas tal como las muestra Meta. Aivora solo publica si la cuenta abierta coincide."}
        </p>
      </div>
      {error === undefined ? null : (
        <div
          role="alert"
          className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-sm text-[#FCA5A5]"
        >
          {error}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          className="h-8 rounded-lg px-3 text-[#D4D4D8] hover:bg-[#17171A] hover:text-white"
        >
          Cancelar
        </Button>
        <Button type="submit" disabled={saving} className="h-8 rounded-lg px-3">
          Guardar
        </Button>
      </div>
    </form>
  )
}

export interface ClientDialogProps {
  readonly form: { readonly client?: Client } | null
  readonly onSave: SaveClient
  readonly onClose: () => void
  readonly onClosed: () => void
}

export function ClientDialog({ form, onSave, onClose, onClosed }: ClientDialogProps): JSX.Element {
  return (
    <Dialog
      open={form !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        onCloseAutoFocus={onClosed}
        className="max-h-[85vh] w-[min(560px,calc(100vw-2rem))] overflow-y-auto border-white/10 bg-[#101012] text-[#EDEDEF]"
      >
        <DialogHeader>
          <DialogTitle>
            {form?.client === undefined ? "Nuevo cliente" : "Editar cliente"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Nombre, iniciales, color, notas de marca, carpeta, cuentas de Meta, memoria y navegador
          </DialogDescription>
        </DialogHeader>
        {form === null ? null : (
          <ClientForm
            {...(form.client === undefined ? {} : { client: form.client })}
            onSave={onSave}
            onClose={onClose}
          />
        )}
        {form?.client === undefined ? null : (
          <>
            <div className="flex items-center gap-3 border-t border-white/7 pt-4">
              <p className="m-0 flex-1 text-xs text-(--ink-200)">
                Colores, letras, logos y forma de hablar que Aivora usa en sus piezas.
              </p>
              <BrandButton client={form.client} onOpen={onClose} />
            </div>
            <ClientMemory
              clientId={form.client.id}
              title="Lo que Aivora recuerda"
              desc="Se usa en los chats de este cliente y en ningún otro."
            />
            {isRemote() ? (
              <OnlyOnComputer title="Navegador" />
            ) : (
              <ClientBrowser clientId={form.client.id} />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
