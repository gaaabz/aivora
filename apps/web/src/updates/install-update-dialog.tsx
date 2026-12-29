import { type JSX, useRef } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { UpdateNotes } from "./update-notes"
import type { AppUpdateControl } from "./use-app-update"

export function InstallUpdateDialog({
  update: { state, confirming, confirm, cancel },
}: {
  readonly update: AppUpdateControl
}): JSX.Element | null {
  const confirmButton = useRef<HTMLButtonElement>(null)
  if (state === null) return null
  return (
    <Dialog open={confirming} onOpenChange={(open) => !open && cancel()}>
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        className="border-line-3 bg-popover"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmButton.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-base">
            ¿Instalar la actualización {state.version} y reiniciar Aivora?
          </DialogTitle>
          <DialogDescription>
            Los trabajos en marcha se interrumpirán. Asegúrate de que todo está listo antes de
            continuar.
          </DialogDescription>
        </DialogHeader>
        {state.notes.items.length === 0 ? null : (
          <section aria-label="Notas de la actualización" className="border-t pt-3">
            <UpdateNotes embedded state={state} />
          </section>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={cancel}>
            Cancelar
          </Button>
          <Button ref={confirmButton} type="button" size="sm" onClick={confirm}>
            Confirmar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
