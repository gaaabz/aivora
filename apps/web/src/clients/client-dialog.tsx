import { type ClientDraft, parseClientDraft } from "@aivora/contracts"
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

import { DEFAULT_COLOR, FormError, IdentityFields } from "./client-fields"
import { initialsOf } from "./clients-store"

export type SaveClient = (draft: ClientDraft) => Promise<string | undefined>

export async function submitClient(
  draft: ClientDraft,
  onSave: SaveClient,
): Promise<string | undefined> {
  const parsed = parseClientDraft(draft)
  return parsed.ok ? onSave(parsed.value) : parsed.error
}

export interface NewClientFormProps {
  readonly onSave: SaveClient
  readonly onClose: () => void
}

export function NewClientForm({ onSave, onClose }: NewClientFormProps): JSX.Element {
  const [name, setName] = useState("")
  const [ownInitials, setOwnInitials] = useState<string>()
  const [color, setColor] = useState(DEFAULT_COLOR)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const initials = ownInitials ?? initialsOf(name)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    const failure = await submitClient({ name, initials, color, brandNotes: "" }, onSave)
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
      <IdentityFields
        name={name}
        initials={initials}
        color={color}
        onChange={(change) => {
          if (change.name !== undefined) setName(change.name)
          if (change.initials !== undefined) setOwnInitials(change.initials)
          if (change.color !== undefined) setColor(change.color)
        }}
      />
      {error === undefined ? null : <FormError>{error}</FormError>}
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

export interface NewClientDialogProps extends NewClientFormProps {
  readonly open: boolean
  readonly onClosed: () => void
}

export function NewClientDialog({
  open,
  onSave,
  onClose,
  onClosed,
}: NewClientDialogProps): JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        onCloseAutoFocus={onClosed}
        className="w-[min(560px,calc(100vw-2rem))] border-white/10 bg-[#101012] text-[#EDEDEF]"
      >
        <DialogHeader>
          <DialogTitle>Nuevo cliente</DialogTitle>
          <DialogDescription className="text-xs text-[#A1A1AA]">
            La marca, las cuentas y lo demás se configuran después en Ajustes › Clientes.
          </DialogDescription>
        </DialogHeader>
        <NewClientForm onSave={onSave} onClose={onClose} />
      </DialogContent>
    </Dialog>
  )
}
