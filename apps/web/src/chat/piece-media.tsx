import type { Piece, PieceMediaFile } from "@aivora/contracts"
import { ChevronLeftIcon, ChevronRightIcon, ImageIcon, PlayIcon } from "lucide-react"
import { type JSX, useState } from "react"

import { ratioLabel } from "@/calendario/calendar-model"
import { Button } from "@/components/ui/button"
import { durationLabel } from "@/graficas/library-model"
import { cn } from "@/lib/utils"
import { PieceImage } from "@/media/piece-image"

import { mediaLabel } from "./live-lote-model"
import { PieceZoom } from "./piece-zoom"

export function mediaBadge(file: PieceMediaFile, count: number): string {
  const extra =
    file.durationMs === undefined
      ? count > 1
        ? String(count)
        : ""
      : durationLabel(file.durationMs)
  return [ratioLabel(file), extra].filter((part) => part !== "").join(" · ")
}

export function mediaSize({ width, height }: PieceMediaFile): string {
  return `${width} × ${height}`
}

const CHIP =
  "absolute z-1 rounded-sm border border-line-1 bg-surface-control px-2 py-1 font-mono text-xs text-(--ink-200)"

export interface PieceMediaFrameProps {
  readonly piece: Piece
  readonly still?: boolean
  readonly badge?: string
  readonly className?: string
}

export function PieceMediaFrame({
  piece,
  still = false,
  badge,
  className,
}: PieceMediaFrameProps): JSX.Element {
  const [picked, setPicked] = useState(0)
  const count = piece.media.length
  const index = Math.min(picked, count - 1)
  const file = piece.media[index]
  const frame =
    "relative isolate flex w-full flex-none items-center justify-center bg-surface-media"
  if (file === undefined) {
    return (
      <span
        data-slot-name="piece-media"
        className={cn(frame, "gap-2 text-xs text-(--ink-250)", className, "h-32")}
      >
        <ImageIcon aria-hidden="true" strokeWidth={1.7} className="size-4" />
        {mediaLabel(piece)}
      </span>
    )
  }
  const name = file.type === "video" ? "Vídeo" : "Imagen"
  return (
    <span data-slot-name="piece-media" className={cn(frame, "h-72 px-4 py-12", className)}>
      <span className={cn(CHIP, "top-2 left-2")}>{badge ?? mediaBadge(file, count)}</span>
      <span className="relative flex h-full max-w-full items-center justify-center">
        <PieceImage
          key={file.id}
          clientId={piece.clientId}
          file={file}
          alt={count === 1 ? `${name} de la pieza` : `${name} ${index + 1} de la pieza`}
          still={still}
          className="max-h-full shadow-media"
        />
        {still && file.type === "video" ? (
          <span className="absolute flex size-8 items-center justify-center rounded-full bg-(--ink-50) text-(--ink-950)">
            <PlayIcon aria-hidden="true" className="size-4 fill-current" />
          </span>
        ) : null}
      </span>
      {still ? null : (
        <>
          <PieceZoom piece={piece} index={index} onIndex={setPicked} />
          <span className={cn(CHIP, "bottom-2 left-2")}>{mediaSize(file)}</span>
        </>
      )}
      {count < 2 ? null : still ? (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-4 flex justify-center gap-1">
          {piece.media.map(({ id }, at) => (
            <span
              key={id}
              className={cn(
                "size-1 rounded-full",
                at === index ? "bg-(--ink-50)" : "bg-(--ink-350)",
              )}
            />
          ))}
        </span>
      ) : (
        <span className="absolute right-2 bottom-2 flex items-center gap-1 text-xs text-(--ink-200)">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Diapositiva anterior"
            disabled={index === 0}
            onClick={() => setPicked(index - 1)}
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
          <span aria-live="polite">{`${index + 1} / ${count}`}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Diapositiva siguiente"
            disabled={index === count - 1}
            onClick={() => setPicked(index + 1)}
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </span>
      )}
    </span>
  )
}
