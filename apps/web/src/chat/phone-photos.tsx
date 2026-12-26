import { type JSX, useEffect, useRef, useState } from "react"

import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/ui/button"
import { attachablePhoto } from "@/media/library-api"
import type { PreparedImport } from "@/media/prepare-import"
import { VideoSettingsButton } from "@/media/video-settings"

import type { ComposerFile } from "./attachments"

const EXTENSION = /\.hei[cf]$/i

export function isPhonePhoto({ filename = "", mediaType }: ComposerFile): boolean {
  return /^image\/hei[cf]$/.test(mediaType) || EXTENSION.test(filename)
}

async function convert(url: string, signal: AbortSignal): Promise<PreparedImport> {
  try {
    return await attachablePhoto(await (await fetch(url)).blob(), signal)
  } catch {
    return { ok: false, code: "library_failed", message: "No se pudo leer el archivo." }
  }
}

export function PhonePhotos({
  onConverting,
}: {
  readonly onConverting: (converting: boolean) => void
}): JSX.Element | null {
  const { files, add, remove } = usePromptInputAttachments()
  const [failure, setFailure] = useState<{ readonly text: string; readonly missing: boolean }>()
  const photo = files.find(isPhonePhoto)
  const id = photo?.id
  const latest = useRef({ photo, add, remove })
  latest.current = { photo, add, remove }

  useEffect(() => {
    onConverting(id !== undefined)
    const source = latest.current.photo
    if (id === undefined || source === undefined) return
    const stop = new AbortController()
    setFailure(undefined)
    void convert(source.url, stop.signal).then((converted) => {
      if (stop.signal.aborted) return
      const name = source.filename ?? "Foto.heic"
      latest.current.remove(id)
      if (converted.ok) {
        const { body } = converted
        latest.current.add([
          new File([body], `${name.replace(EXTENSION, "")}.jpg`, { type: body.type }),
        ])
      } else {
        setFailure({
          text: `${name}: ${converted.message}`,
          missing: converted.code === "converter_missing",
        })
      }
    })
    return () => stop.abort()
  }, [id, onConverting])

  if (photo === undefined && failure === undefined) return null
  return (
    <div className="flex w-full flex-wrap items-center gap-3 px-4 pt-3 text-sm">
      {photo === undefined ? (
        <>
          <span role="alert" className="basis-full break-words text-danger">
            {failure?.text}
          </span>
          {failure?.missing === true ? <VideoSettingsButton /> : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => setFailure(undefined)}>
            Cerrar
          </Button>
        </>
      ) : (
        <>
          <span role="status" className="min-w-0 flex-1 truncate text-(--ink-200)">
            {`Preparando ${photo.filename ?? "la foto"}…`}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => remove(photo.id)}>
            Cancelar
          </Button>
        </>
      )}
    </div>
  )
}
