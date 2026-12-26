import {
  isEditableStatus,
  type MediaTarget,
  type Piece,
  type PieceMediaFile,
  type StoredMime,
} from "@aivora/contracts"
import { type JSX, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useLotes } from "@/lotes/lotes-context"

import { type LoadedImage, loadImage, readMediaBridge, restoreVersion } from "./piece-image-model"

const LOADING: LoadedImage = { status: "loading" }

export function useImage(clientId: string, id: string, mime: StoredMime): LoadedImage {
  const [image, setImage] = useState(LOADING)
  useEffect(() => {
    let current = true
    let src: string | undefined
    setImage(LOADING)
    const bridge = readMediaBridge((globalThis as { aivora?: unknown }).aivora)
    void loadImage(bridge, { clientId, id, mime }).then((loaded) => {
      if (loaded.status === "ready") {
        src = loaded.src
        if (!current) URL.revokeObjectURL(src)
      }
      if (current) setImage(loaded)
    })
    return () => {
      current = false
      if (src !== undefined) URL.revokeObjectURL(src)
    }
  }, [clientId, id, mime])
  return image
}

export function StoredImage({
  target: { clientId, id, mime },
  className,
}: {
  readonly target: MediaTarget
  readonly className?: string
}): JSX.Element | null {
  const image = useImage(clientId, id, mime)
  if (image.status === "error") return null
  if (image.status === "loading") return <span className={cn("block", className)} />
  return <img src={image.src} alt="" className={cn("block object-contain", className)} />
}

export interface PieceImageProps {
  readonly clientId: string
  readonly file: PieceMediaFile
  readonly alt: string
  readonly className?: string
  readonly still?: boolean
}

export function PieceImage({
  clientId,
  file,
  alt,
  className,
  still = false,
}: PieceImageProps): JSX.Element {
  const image = useImage(clientId, file.id, file.mime)
  const shape = cn("max-w-full flex-none rounded-md border border-line-1", className)
  const style = { aspectRatio: `${file.width} / ${file.height}` }
  if (image.status === "ready" && file.type === "video") {
    return (
      // biome-ignore lint/a11y/useMediaCaption: stored videos carry no caption file
      <video
        data-slot-name="piece-video"
        src={image.src}
        aria-label={alt}
        controls={!still}
        className={cn("object-contain", shape)}
        style={style}
      />
    )
  }
  if (image.status === "ready") {
    return (
      <img
        data-slot-name="piece-image"
        src={image.src}
        alt={alt}
        className={cn("object-contain", shape)}
        style={style}
      />
    )
  }
  return (
    <span
      data-slot-name="piece-image"
      role={image.status === "error" ? "alert" : "status"}
      className={cn(
        "flex items-center justify-center p-2 text-center text-xs text-(--ink-250)",
        shape,
      )}
      style={style}
    >
      {image.status === "error"
        ? image.message
        : file.type === "video"
          ? "Cargando vídeo…"
          : "Cargando imagen…"}
    </span>
  )
}

export function ImageVersions({ piece }: { readonly piece: Piece }): JSX.Element | null {
  const { change } = useLotes()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const files = piece.media.filter(({ versions = [] }) => versions.length > 0)
  if (files.length === 0 || !isEditableStatus(piece.status)) return null

  const restore = async (currentId: string, version: PieceMediaFile): Promise<void> => {
    setBusy(true)
    setError(await restoreVersion(change, piece, currentId, version))
    setBusy(false)
  }

  return (
    <div data-slot-name="image-versions" className="flex flex-col gap-2">
      <span className="font-medium text-(--ink-250) text-xs">Otras versiones</span>
      <div className="flex gap-2 overflow-x-auto">
        {files.flatMap(({ id, versions = [] }) =>
          versions.map((version, index) => (
            <div key={version.id} className="flex flex-none flex-col items-center gap-2">
              <PieceImage
                clientId={piece.clientId}
                file={version}
                alt={`Versión ${index + 1}`}
                className="h-24"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                aria-label={`Usar la versión ${index + 1}`}
                onClick={() => void restore(id, version)}
              >
                Usar esta
              </Button>
            </div>
          )),
        )}
      </div>
      {piece.status === "draft" ? null : (
        <span className="text-(--ink-250) text-xs">
          Al cambiar de versión, la pieza vuelve a borrador.
        </span>
      )}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-[#FCA5A5] text-sm">
          {error}
        </p>
      )}
    </div>
  )
}
