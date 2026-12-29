import { approvedPartsOf, type Piece } from "@aivora/contracts"
import type { FormEvent, JSX } from "react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export const FIX_LABEL = "Pedir un cambio"
const CREATE_VISUAL = "Crea la gráfica de esta pieza a partir de su texto, con su formato."
export const FIX_NOTE =
  "El agente de esta conversación cambiará solo lo que pidas, a partir de la versión que ves."
export const FIX_UNSAVED_NOTE = "Guarda o descarta tus cambios antes de pedir un cambio."
export const FIX_DRAFT_NOTE =
  "Al pedirlo, la pieza vuelve a borrador para que el agente pueda cambiarla. Solo tendrás que aprobar lo que cambie."

function mediaNote({ media }: Piece): string {
  const [first] = media
  if (first === undefined) return ""
  if (media.length === 1) {
    const [name, tool] =
      first.type === "video" ? ["vídeo", "create_video"] : ["imagen", "create_design"]
    return ` Versión en pantalla: ${name} ${first.id}. Si el cambio la afecta, lee su diseño con read_design, cambia solo lo pedido y guárdala con ${tool}.`
  }
  const list = media.map(({ id }, index) => `${index + 1}: ${id}`).join(", ")
  return ` Versiones en pantalla, en orden: ${list}. Si el cambio afecta a alguna, lee su diseño con read_design, cambia solo lo pedido y guárdala con create_design.`
}

export function fixPrompt(piece: Piece, name: string, request: string): string {
  return `Cambio · ${name}: ${request.trim()}\n\nPara el texto usa edit_piece (pieceId: ${piece.id}, revision: ${piece.revision}).${mediaNote(piece)}`
}

export function visualPrompt(piece: Piece, name: string): string {
  if (!approvedPartsOf(piece).includes("text")) return fixPrompt(piece, name, CREATE_VISUAL)
  return `Cambio · ${name}: ${CREATE_VISUAL} El texto ya está aprobado: úsalo tal cual y no lo cambies.\n\nPieza: ${piece.id}, revision: ${piece.revision}.`
}

export function createVisualLabel({ format }: Piece): string {
  return format === "video" ? "Crear vídeo" : "Crear gráfica"
}

const SLIDE_PREFIX = /^Diapositiva (\d+): /

export function slideOf(request: string): string {
  return SLIDE_PREFIX.exec(request)?.[1] ?? ""
}

export function withSlide(request: string, slide: string): string {
  const text = request.replace(SLIDE_PREFIX, "")
  return slide === "" ? text : `Diapositiva ${slide}: ${text}`
}

export interface LoteFixProps {
  readonly piece: Piece
  readonly request: string
  readonly unsaved: boolean
  readonly busy: boolean
  readonly onRequest: (text: string) => void
  readonly onSend: () => void
}

export function LoteFix({
  piece,
  request,
  unsaved,
  busy,
  onRequest,
  onSend,
}: LoteFixProps): JSX.Element {
  const empty = withSlide(request, "").trim() === ""
  const blocked = busy || unsaved || empty
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!blocked) onSend()
  }
  const id = `lote-fix-${piece.id}`
  return (
    <form
      data-slot-name="lote-fix"
      onSubmit={submit}
      className="flex flex-none flex-col gap-2 rounded-xl border border-line-subtle bg-surface-block p-3"
    >
      <label htmlFor={id} className="font-medium text-(--ink-150)">
        {FIX_LABEL}
      </label>
      {piece.media.length < 2 ? null : (
        <div className="flex flex-col gap-2">
          <span className="text-xs text-(--ink-250)">
            Elige una diapositiva para cambiar solo esa.
          </span>
          <ToggleGroup
            type="single"
            spacing={1}
            aria-label="Diapositiva que cambia"
            value={slideOf(request)}
            onValueChange={(slide) => onRequest(withSlide(request, slide))}
            className="flex w-full flex-wrap gap-1"
          >
            {piece.media.map(({ id: mediaId }, index) => (
              <ToggleGroupItem
                key={mediaId}
                value={String(index + 1)}
                aria-label={`Diapositiva ${index + 1}`}
                className="size-8 rounded-md border border-line-1 touch:size-11 text-sm data-[state=on]:border-brand"
              >
                {index + 1}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}
      <Textarea
        id={id}
        rows={2}
        value={request}
        aria-describedby={`${id}-note`}
        onChange={(event) => onRequest(event.target.value)}
        placeholder="Qué cambio en esta pieza…"
        className="min-h-0 rounded-lg border-line-1 bg-surface-input px-3 py-2 text-sm"
      />
      <div className="flex items-end gap-2">
        <span id={`${id}-note`} className="flex-1 text-xs text-(--ink-250)">
          {unsaved ? FIX_UNSAVED_NOTE : piece.status === "draft" ? FIX_NOTE : FIX_DRAFT_NOTE}
        </span>
        <Button
          type="submit"
          variant="secondary"
          aria-disabled={blocked}
          className="h-8 flex-none rounded-lg px-3 aria-disabled:opacity-50"
        >
          Pedir
        </Button>
      </div>
    </form>
  )
}
