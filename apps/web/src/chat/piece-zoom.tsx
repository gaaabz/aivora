import type { Piece } from "@aivora/contracts"
import { ChevronLeftIcon, ChevronRightIcon, MaximizeIcon, XIcon } from "lucide-react"
import { type JSX, type KeyboardEvent, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { PieceImage } from "@/media/piece-image"

import { pieceName } from "./live-lote-model"
import { NetworkTile } from "./network-tile"

const ZOOM_SLOT = "piece-zoom"
export const ZOOM_SELECTOR = `[data-slot-name=${ZOOM_SLOT}]`

const STEP = "size-10 flex-none rounded-full"

export interface PieceZoomProps {
  readonly piece: Piece
  readonly index: number
  readonly onIndex: (index: number) => void
}

export function PieceZoom({ piece, index, onIndex }: PieceZoomProps): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const file = piece.media[index]
  if (file === undefined) return null
  const video = file.type === "video"
  const last = piece.media.length - 1
  const label = video ? "Ampliar el vídeo" : "Ampliar la imagen"
  const onKeyDown = (event: KeyboardEvent): void => {
    if (video) return
    if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1)
    if (event.key === "ArrowRight" && index < last) onIndex(index + 1)
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title="Ampliar"
          className={cn(
            "touch-target absolute flex cursor-zoom-in items-start justify-end outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            video ? "top-2 right-2 rounded-md" : "inset-0 p-2",
          )}
        >
          <span className="flex size-8 items-center justify-center rounded-md border border-line-1 bg-surface-control text-(--ink-200)">
            <MaximizeIcon aria-hidden="true" strokeWidth={1.7} className="size-4" />
          </span>
        </button>
      </DialogTrigger>
      <DialogContent
        data-slot-name={ZOOM_SLOT}
        showCloseButton={false}
        onKeyDown={onKeyDown}
        className="flex h-[92vh] w-[min(1200px,calc(100vw-2rem))] max-w-none flex-col gap-4 rounded-2xl border-line-2 bg-surface-block p-4 phone:h-[calc(100dvh-2rem)] phone:gap-2 phone:p-3 sm:max-w-none"
      >
        <div className="flex flex-none items-center gap-3">
          <NetworkTile network={piece.network} size={24} glyph={14} radius={7} />
          <DialogTitle className="min-w-0 truncate text-sm font-medium">
            {pieceName(piece)}
          </DialogTitle>
          <DialogDescription className="flex-1 font-mono text-xs text-(--ink-250)">
            {`${file.width} × ${file.height}`}
          </DialogDescription>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Cerrar">
              <XIcon aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center gap-4 phone:gap-2">
          {last === 0 ? null : (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Diapositiva anterior"
              disabled={index === 0}
              onClick={() => onIndex(index - 1)}
              className={STEP}
            >
              <ChevronLeftIcon aria-hidden="true" />
            </Button>
          )}
          <div className="flex h-full min-w-0 flex-1 items-center justify-center">
            <PieceImage
              key={file.id}
              clientId={piece.clientId}
              file={file}
              alt={`${pieceName(piece)}, ampliada`}
              className="max-h-full"
            />
          </div>
          {last === 0 ? null : (
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Diapositiva siguiente"
              disabled={index === last}
              onClick={() => onIndex(index + 1)}
              className={STEP}
            >
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          )}
        </div>
        {last === 0 ? null : (
          <span aria-live="polite" className="flex-none text-center text-xs text-(--ink-200)">
            {`${index + 1} / ${piece.media.length}`}
          </span>
        )}
      </DialogContent>
    </Dialog>
  )
}
