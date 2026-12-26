import type { Client } from "@aivora/contracts"
import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import type { PastedKey } from "./pasted-keys"
import { type SaveSecret, SecretForm } from "./secret-form"

export interface PastedKeyWarningProps {
  readonly pastedKey: PastedKey
  readonly clients: readonly Client[]
  readonly onSave: SaveSecret
  readonly onRemove: () => void
  readonly onSend: () => void
}

export function pastedKeyTitle({ label }: PastedKey): string {
  return label === "Clave privada"
    ? "Tu mensaje contiene una clave privada"
    : `Tu mensaje contiene una clave de ${label}`
}

export function pastedKeyText({ purpose }: PastedKey): string {
  const risk = "Si la envías, el agente la verá y quedará escrita en la conversación."
  return purpose === null
    ? `${risk} Claude usa su propio inicio de sesión, así que Aivora no guarda esta clave.`
    : `${risk} Guárdala en Ajustes › Claves y Aivora la quitará del mensaje.`
}

export function PastedKeyWarning({
  pastedKey,
  clients,
  onSave,
  onRemove,
  onSend,
}: PastedKeyWarningProps): JSX.Element {
  const { label, purpose, value } = pastedKey
  const send = (
    <Button type="button" variant="ghost" onClick={onSend}>
      Enviar igualmente
    </Button>
  )
  if (purpose === null) {
    return (
      <div className="flex flex-wrap justify-end gap-2">
        {send}
        <Button type="button" onClick={onRemove}>
          Quitar del mensaje
        </Button>
      </div>
    )
  }
  return (
    <SecretForm
      key={value}
      clients={clients}
      pasted={{ name: label, purpose, value }}
      submitLabel="Guardar y quitar"
      onSave={onSave}
      onSaved={onRemove}
    >
      {send}
      <Button type="button" variant="outline" onClick={onRemove}>
        Solo quitar
      </Button>
    </SecretForm>
  )
}

export function PastedKeyDialog({
  onCancel,
  onClosed,
  ...props
}: PastedKeyWarningProps & {
  readonly onCancel: () => void
  readonly onClosed: () => void
}): JSX.Element {
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onCancel())}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onClosed()
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 text-lg">{pastedKeyTitle(props.pastedKey)}</DialogTitle>
          <DialogDescription className="text-sm">
            {pastedKeyText(props.pastedKey)}
          </DialogDescription>
        </DialogHeader>
        <PastedKeyWarning {...props} />
      </DialogContent>
    </Dialog>
  )
}
