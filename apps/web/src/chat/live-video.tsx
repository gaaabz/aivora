import {
  EDIT_VIDEO_TOOL,
  type PieceMediaFile,
  parsePieceMedia,
  type TurnItem,
} from "@aivora/contracts"
import { type JSX, useState } from "react"

import { Button } from "@/components/ui/button"
import { durationLabel } from "@/graficas/library-model"
import { PieceImage } from "@/media/piece-image"

import type { ProviderRow, ProviderVideoRow } from "./model/rows"
import { outputText } from "./provider-rows"

interface MadeVideo {
  readonly name: string
  readonly file: PieceMediaFile
  readonly megabytes: number
}

function madeVideo(item: TurnItem | undefined): MadeVideo | undefined {
  if (
    item?.type !== "dynamic_tool" ||
    item.status !== "completed" ||
    !item.name.endsWith(EDIT_VIDEO_TOOL)
  ) {
    return undefined
  }
  try {
    const { videoId, name, size, seconds, megabytes } = JSON.parse(
      outputText(item.output),
    ) as Record<string, unknown>
    const [width, height] = String(size).split("x").map(Number)
    const file = parsePieceMedia({
      id: videoId,
      type: "video",
      mime: "video/mp4",
      width,
      height,
      durationMs: Math.round(Number(seconds) * 1000),
    })
    return file.ok
      ? { name: String(name), file: file.value, megabytes: Number(megabytes) }
      : undefined
  } catch {
    return undefined
  }
}

export function withVideoRows(
  rows: readonly ProviderRow[],
  items: readonly TurnItem[],
  clientId: string | undefined,
): readonly ProviderRow[] {
  if (clientId === undefined) return rows
  const byId = new Map(items.map((item) => [item.id, item]))
  const last = items.findLast((item) => madeVideo(item) !== undefined)?.id
  if (last === undefined) return rows
  return rows.flatMap((row): readonly ProviderRow[] =>
    row.kind === "provider-work-group"
      ? [
          row,
          ...row.entries.flatMap(({ id }): ProviderVideoRow[] => {
            const made = madeVideo(byId.get(id))
            return made === undefined
              ? []
              : [
                  {
                    kind: "provider-video",
                    id: `video:${id}`,
                    clientId,
                    latest: id === last,
                    ...made,
                  },
                ]
          }),
        ]
      : [row],
  )
}

export function LiveVideoCard({ row }: { readonly row: ProviderVideoRow }): JSX.Element {
  const { clientId, name, file, megabytes, latest } = row
  const [open, setOpen] = useState(latest)
  return (
    <section
      data-slot-name="live-video"
      aria-label={`Vídeo editado: ${name}`}
      className="flex flex-col items-start gap-3 rounded-xl border border-line-subtle bg-surface-block p-4"
    >
      <div className="flex max-w-full flex-col gap-1">
        <span className="text-sm font-medium break-words text-(--ink-150)">{name}</span>
        <span className="text-xs text-(--ink-250)">
          {`${durationLabel(file.durationMs ?? 0)} · ${file.width} × ${file.height} · ${megabytes.toLocaleString("es")} MB · Guardado en Gráficas`}
        </span>
      </div>
      {open ? (
        <PieceImage clientId={clientId} file={file} alt={name} className="max-h-80" />
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          Ver vídeo
        </Button>
      )}
    </section>
  )
}
