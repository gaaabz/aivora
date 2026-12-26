import type { Client } from "@aivora/contracts"
import { type JSX, useState } from "react"

import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { importAttached, PHOTO_TYPES } from "@/media/library-api"

export function SaveToLibrary({ client }: { readonly client: Client }): JSX.Element | null {
  const { files } = usePromptInputAttachments()
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState<readonly string[]>([])
  const photos = files.filter(({ mediaType }) => PHOTO_TYPES.includes(mediaType))
  const waiting = photos.filter(({ id }) => !saved.has(id))
  if (photos.length === 0) return null

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailures([])
    for (const photo of waiting) {
      const outcome = await importAttached(client.id, photo)
      if (outcome.ok) setSaved((previous) => new Set([...previous, photo.id]))
      else setFailures((previous) => [...previous, `${photo.filename}: ${outcome.message}`])
    }
    setBusy(false)
  }

  return (
    <div className="flex w-full items-center gap-3" data-slot-name="save-to-library">
      {waiting.length === 0 ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={busy}
          onClick={() => void save()}
          className="max-w-full min-w-0 aria-disabled:opacity-50"
        >
          <span className="truncate">
            {busy
              ? "Guardando…"
              : `Guardar ${waiting.length === 1 ? "la foto" : "las fotos"} en la biblioteca de ${client.name}`}
          </span>
        </Button>
      )}
      <span
        role="status"
        className={cn("text-xs", failures.length > 0 ? "text-danger" : "text-(--ink-200)")}
      >
        {failures.length > 0
          ? failures.join(" ")
          : waiting.length === 0
            ? `En la biblioteca de ${client.name}`
            : ""}
      </span>
    </div>
  )
}
