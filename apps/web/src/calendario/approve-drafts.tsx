import { lacksMedia } from "@aivora/contracts"
import { CircleCheck } from "lucide-react"
import { type JSX, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { approvalLabel } from "@/lotes/piece-approval"
import { type DraftFailure, draftsLabel, leftOutLabel } from "./approve-drafts-model"
import { type CalendarEvent, shortDate } from "./calendar-model"
import { dateFromKey } from "./today"

export interface ApproveDraftsListProps {
  readonly drafts: readonly CalendarEvent[]
}

export function ApproveDraftsList({ drafts }: ApproveDraftsListProps): JSX.Element {
  return (
    <ul
      className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto"
      data-slot-name="approve-drafts-list"
    >
      {drafts.map((event) => (
        <li
          key={event.id}
          className="flex min-w-0 items-center gap-3 rounded-[9px] bg-surface-block px-3 py-3"
        >
          <span className="flex-none font-mono text-xs text-muted-foreground">
            {event.date === undefined ? "Sin fecha" : `${shortDate(dateFromKey(event.date))} · `}
            {event.time}
          </span>
          <span className="max-w-[120px] flex-none truncate text-xs text-muted-foreground">
            {event.client?.name}
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{event.title}</span>
          <span className="flex-none text-xs text-muted-foreground">
            {approvalLabel(event.piece)}
          </span>
          <span className="flex h-6 flex-none items-center rounded-full bg-amber-400/12 px-2 text-xs text-amber-400">
            Borrador
          </span>
        </li>
      ))}
    </ul>
  )
}

export function DraftFailures({
  failures,
}: {
  readonly failures: readonly DraftFailure[]
}): JSX.Element | null {
  if (failures.length === 0) return null
  return (
    <ul role="alert" className="flex flex-col gap-1 text-sm text-[#FCA5A5]">
      {failures.map(({ id, title, message }) => (
        <li key={id}>
          <span className="font-medium">{title}</span>: {message}
        </li>
      ))}
    </ul>
  )
}

export interface ApproveDraftsProps {
  readonly drafts: readonly CalendarEvent[]
  readonly trigger?: string
  readonly confirm?: string
  readonly onApprove: (drafts: readonly CalendarEvent[]) => Promise<readonly DraftFailure[]>
}

export function ApproveDrafts({
  drafts,
  trigger,
  confirm = "Aprobar y programar",
  onApprove,
}: ApproveDraftsProps): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState<readonly DraftFailure[]>([])
  const ready = drafts.filter(({ piece }) => !lacksMedia(piece))
  const leftOut = drafts.length - ready.length
  if (ready.length === 0 && !open) return null
  const label = ready.length === 0 ? "Aprobar borradores" : draftsLabel(ready.length)
  const approve = async (): Promise<void> => {
    setBusy(true)
    setFailures([])
    const failed = await onApprove(ready)
    setBusy(false)
    setFailures(failed)
    setOpen(failed.length > 0)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setFailures([])
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" className="ml-auto h-8 gap-2 px-3 font-semibold">
          <CircleCheck className="size-4" aria-hidden="true" />
          {trigger ?? label}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="w-[520px] gap-3">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <ApproveDraftsList drafts={ready} />
        {leftOut === 0 ? null : (
          <p className="m-0 text-sm text-muted-foreground">{leftOutLabel(leftOut)}</p>
        )}
        <DraftFailures failures={failures} />
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>
              {failures.length > 0 ? "Cerrar" : "Cancelar"}
            </Button>
          </DialogClose>
          {ready.length > 0 ? (
            <Button disabled={busy} onClick={() => void approve()}>
              {busy ? "Guardando…" : confirm}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
