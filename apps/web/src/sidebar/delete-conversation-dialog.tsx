import type { JSX } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

export interface DeleteTarget {
  readonly id: string
  readonly title: string
}

export function DeleteConversationDialog({
  target,
  onClose,
  onConfirm,
}: {
  readonly target: DeleteTarget | null
  readonly onClose: () => void
  readonly onConfirm: (id: string) => void
}): JSX.Element {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="border-line-3 bg-popover">
        <DialogHeader>
          <DialogTitle className="text-base">¿Eliminar “{target?.title}”?</DialogTitle>
          <DialogDescription>
            Se borran la conversación y su historial, y no se pueden recuperar. Las piezas, los
            archivos, las tareas y la marca del cliente se conservan.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              if (target !== null) onConfirm(target.id)
              onClose()
            }}
          >
            Eliminar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
