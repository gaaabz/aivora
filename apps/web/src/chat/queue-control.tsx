import { ChevronDown, Pencil, SendHorizontal, X } from "lucide-react"
import type { JSX } from "react"
import { useState } from "react"

import { cn } from "@/lib/utils"

import { AttachmentThumb } from "./attachment-tile"
import type { QueuedRun } from "./use-turn-controls"

export const QUEUE_VISIBLE_ROWS = 3

export const QUEUE_COPY = {
  held: "La cola está en pausa",
  sendNow: "Enviar ahora",
  sendNowUnsupported: "Este turno no admite dirigir mensajes",
  edit: "Editar en el compositor",
  editing: "Editando en el compositor",
  cancelEdit: "Cancelar",
  saving: "Guardando",
  remove: "Quitar de la cola",
  removeAria: "Quitar mensaje en cola",
  showLess: "Mostrar menos",
} as const

export function queueHeader(count: number): string {
  return `${count} en cola`
}

export function showMoreLabel(hidden: number): string {
  return `Mostrar ${hidden} más`
}

export function queuePositionDescription(position: number, total: number): string {
  return `Mensaje en cola ${position} de ${total}, no enviado`
}

export function visibleQueueRows(
  queue: readonly QueuedRun[],
  expanded: boolean,
): readonly QueuedRun[] {
  return expanded ? queue : queue.slice(0, QUEUE_VISIBLE_ROWS)
}

export interface QueueControlViewProps {
  readonly queue: readonly QueuedRun[]
  readonly held: boolean
  readonly supportsSteer: boolean
  readonly busyRuns: ReadonlySet<string>
  readonly editingRunId: string | null
  readonly savingRunId: string | null
  readonly onPromote: (runId: string) => void
  readonly onEdit: (run: QueuedRun) => void
  readonly onCancelEdit: () => void
  readonly onRemove: (runId: string) => void
  readonly initialOpen?: boolean
  readonly initialExpanded?: boolean
}

const ACTION =
  "touch-target flex size-8 items-center justify-center rounded-md text-(--ink-250) hover:bg-surface-hover hover:text-(--ink-100) disabled:opacity-50 disabled:hover:bg-transparent"

export function QueueControlView(props: QueueControlViewProps): JSX.Element | null {
  const [open, setOpen] = useState(props.initialOpen ?? true)
  const [expanded, setExpanded] = useState(props.initialExpanded ?? false)
  const total = props.queue.length
  if (total === 0) return null
  const rows = visibleQueueRows(props.queue, expanded)
  const hidden = total - rows.length

  return (
    <section
      data-slot-name="queue-control"
      aria-label={queueHeader(total)}
      className="mb-2 rounded-xl border border-line-3 bg-surface-card text-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="touch-target flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-(--ink-200)"
      >
        <ChevronDown
          aria-hidden="true"
          className={cn("size-4 transition-transform", open ? "" : "-rotate-90")}
        />
        {queueHeader(total)}
      </button>
      {open && props.held ? (
        <p role="status" className="px-3 pb-2 text-xs text-(--ink-250)">
          {QUEUE_COPY.held}
        </p>
      ) : null}
      {open ? (
        <ol className="flex flex-col gap-1 px-2 pb-2">
          {rows.map((run) => {
            const saving = props.savingRunId === run.runId
            const busy = props.busyRuns.has(run.runId) || saving
            const editing = props.editingRunId === run.runId
            const descriptionId = `queued-${run.runId}-position`
            return (
              <li
                key={run.runId}
                data-run-id={run.runId}
                aria-describedby={descriptionId}
                aria-disabled={busy || undefined}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-2 py-1",
                  busy ? "opacity-60" : "",
                )}
              >
                <span id={descriptionId} className="sr-only">
                  {queuePositionDescription(run.position, total)}
                </span>
                {run.attachments?.map((attachment, index) => (
                  <AttachmentThumb
                    key={`${String(index)}:${attachment.name}`}
                    attachment={attachment}
                  />
                ))}
                <span className="min-w-0 flex-1 truncate text-(--ink-150)">{run.text}</span>
                {editing ? (
                  <>
                    <span className="text-xs text-(--ink-250)">
                      {saving ? QUEUE_COPY.saving : QUEUE_COPY.editing}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={props.onCancelEdit}
                      className="touch-target rounded-md px-2 py-1 text-xs text-(--ink-200) hover:bg-surface-hover disabled:opacity-50"
                    >
                      {QUEUE_COPY.cancelEdit}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-label={QUEUE_COPY.sendNow}
                      title={
                        props.supportsSteer ? QUEUE_COPY.sendNow : QUEUE_COPY.sendNowUnsupported
                      }
                      disabled={busy || !props.supportsSteer}
                      onClick={() => props.onPromote(run.runId)}
                      className={ACTION}
                    >
                      <SendHorizontal aria-hidden="true" className="size-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={QUEUE_COPY.edit}
                      title={QUEUE_COPY.edit}
                      disabled={busy}
                      onClick={() => props.onEdit(run)}
                      className={ACTION}
                    >
                      <Pencil aria-hidden="true" className="size-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={QUEUE_COPY.removeAria}
                      title={QUEUE_COPY.remove}
                      disabled={busy}
                      onClick={() => props.onRemove(run.runId)}
                      className={ACTION}
                    >
                      <X aria-hidden="true" className="size-4" />
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ol>
      ) : null}
      {open && (hidden > 0 || expanded) && total > QUEUE_VISIBLE_ROWS ? (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="w-full px-3 pb-2 text-left text-xs text-(--ink-250) hover:text-(--ink-100)"
        >
          {expanded ? QUEUE_COPY.showLess : showMoreLabel(hidden)}
        </button>
      ) : null}
    </section>
  )
}
