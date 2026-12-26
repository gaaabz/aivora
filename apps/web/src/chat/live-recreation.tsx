import { CREATE_DESIGN_TOOL, type TurnItem } from "@aivora/contracts"
import { ImagesIcon, XIcon } from "lucide-react"
import { type JSX, useState } from "react"
import { BrandPicture } from "@/clients/brand/brand-entry"
import { openBrand } from "@/clients/brand/brand-store"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"

import { LoteBlockHeader } from "./lote-block-header"
import type { ProviderRecreationRow, ProviderRow, RecreationPair } from "./model/rows"

function pairOf(item: TurnItem): RecreationPair | undefined {
  if (item.type !== "dynamic_tool" || !item.name.endsWith(CREATE_DESIGN_TOOL)) return undefined
  const { recreates } = (item.input ?? {}) as { recreates?: unknown }
  const [, copy] = /recreationId\W+([\w-]+)/.exec(JSON.stringify(item.output ?? "")) ?? []
  return typeof recreates === "string" && copy !== undefined
    ? { original: recreates, copy }
    : undefined
}

export function withRecreationRows(
  rows: readonly ProviderRow[],
  items: readonly TurnItem[],
  clientId: string | undefined,
): readonly ProviderRow[] {
  if (clientId === undefined) return rows
  const runs = new Map<string, { readonly last: string; readonly pairs: Map<string, string> }>()
  for (const item of items) {
    const pair = pairOf(item)
    if (pair === undefined) continue
    const pairs = runs.get(item.runId)?.pairs ?? new Map<string, string>()
    runs.set(item.runId, { last: item.id, pairs: pairs.set(pair.original, pair.copy) })
  }
  if (runs.size === 0) return rows
  return rows.flatMap((row): readonly ProviderRow[] => {
    if (row.kind !== "provider-work-group") return [row]
    const cards = [...runs].flatMap(([runId, { last, pairs }]): ProviderRecreationRow[] =>
      row.entries.some(({ id }) => id === last)
        ? [
            {
              kind: "provider-recreation",
              id: `recreation:${runId}`,
              clientId,
              pairs: [...pairs].map(([original, copy]) => ({ original, copy })),
            },
          ]
        : [],
    )
    return [row, ...cards]
  })
}

const SIDES = [
  { side: "original", label: "Original" },
  { side: "copy", label: "Recreación" },
] as const

export function LiveRecreationCard({ row }: { readonly row: ProviderRecreationRow }): JSX.Element {
  const { clientId, pairs } = row
  const [open, setOpen] = useState<RecreationPair>()
  return (
    <section
      aria-label="Comprobación de la marca"
      data-slot-name="live-recreation"
      className="overflow-hidden rounded-xl border border-line-1"
    >
      <LoteBlockHeader
        icon={ImagesIcon}
        title="¿Se ven iguales?"
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => openBrand(clientId)}>
            Ver marca
          </Button>
        }
      >
        Toca una imagen para verla en grande.
      </LoteBlockHeader>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(288px,1fr))] gap-4 p-4">
        {pairs.map((pair, index) => (
          <li key={pair.original}>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`Ampliar la comparación ${index + 1}`}
              onClick={() => setOpen(pair)}
              className="grid w-full cursor-pointer grid-cols-2 gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {SIDES.map(({ side, label }) => (
                <span key={side} className="flex min-w-0 flex-col gap-1">
                  <BrandPicture
                    clientId={clientId}
                    id={pair[side]}
                    alt={label}
                    className="aspect-4/5"
                  />
                  <span className="text-sm text-(--ink-150)">{label}</span>
                </span>
              ))}
            </button>
          </li>
        ))}
      </ul>
      <Dialog
        open={open !== undefined}
        onOpenChange={(shown) => {
          if (!shown) setOpen(undefined)
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="flex h-[92vh] w-[min(1200px,calc(100vw-2rem))] max-w-none flex-col gap-4 rounded-2xl border-line-2 bg-surface-block p-4 sm:max-w-none"
        >
          <div className="flex flex-none items-center justify-between">
            <DialogTitle className="text-xl">Original y recreación</DialogTitle>
            <DialogDescription className="sr-only">
              La publicación del cliente junto a la recreación, al mismo tamaño
            </DialogDescription>
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Cerrar">
                <XIcon aria-hidden="true" className="size-4" />
              </Button>
            </DialogClose>
          </div>
          {open === undefined ? null : (
            <div className="grid min-h-0 flex-1 grid-cols-2 gap-4">
              {SIDES.map(({ side, label }) => (
                <figure key={side} className="m-0 flex min-h-0 min-w-0 flex-col gap-2">
                  <BrandPicture
                    clientId={clientId}
                    id={open[side]}
                    alt={`${label} en grande`}
                    className="min-h-0 flex-1"
                  />
                  <figcaption className="flex-none text-center text-sm">{label}</figcaption>
                </figure>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}
