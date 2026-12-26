import type { PieceStatus } from "@aivora/contracts"
import { Pencil } from "lucide-react"
import type { JSX } from "react"
import { NETWORK_NAMES, NetworkTile } from "@/chat/network-tile"
import { ClientAvatar } from "@/clients/client-avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { type CalendarEvent, STATUS } from "../calendar-model"
import { STATUS_ICONS } from "../status-icons"

const CHIP_ICONS = { ...STATUS_ICONS, draft: Pencil }

export interface EventChipProps {
  readonly event: CalendarEvent
  readonly selected: boolean
  readonly onSelect: (id: string) => void
}

const CHIP_SURFACE =
  "h-auto w-full min-w-0 rounded-lg border font-normal whitespace-normal hover:bg-surface-selected dark:hover:bg-surface-selected"

function chipState(selected: boolean): string {
  return selected ? "border-white/25 bg-surface-selected" : "border-transparent bg-[#1A1A1D]"
}

export function EventChip({ event, selected, onSelect }: EventChipProps): JSX.Element {
  const status = STATUS[event.status]
  const StatusIcon = CHIP_ICONS[event.status]
  const { client } = event
  return (
    <Button
      type="button"
      variant="ghost"
      data-slot-name="calendar-event"
      data-event-id={event.id}
      title={event.title}
      aria-pressed={selected}
      onClick={() => onSelect(event.id)}
      className={cn(
        CHIP_SURFACE,
        "@container flex-col items-stretch gap-1 px-2 py-2",
        chipState(selected),
      )}
    >
      <span className="flex items-center gap-1">
        <span className="flex-none @max-[72px]:hidden">
          <NetworkTile network={event.network} size={16} glyph={10} radius={4} />
        </span>
        <span className="font-mono text-xs text-[#D4D4D8]">{event.time}</span>
        <StatusIcon
          aria-label={status.label}
          className="ml-auto size-3 flex-none"
          style={{ color: status.color }}
        />
      </span>
      <span className="line-clamp-2 text-left text-xs wrap-break-word @max-[72px]:line-clamp-3 text-[#E4E4E7]">
        {event.title}
      </span>
      <span className="flex flex-wrap items-center gap-1">
        <span className="hidden flex-1 @max-[72px]:block">
          <NetworkTile network={event.network} size={16} glyph={10} radius={4} />
        </span>
        <span className="mr-auto max-w-full truncate text-left text-xs text-(--ink-250) @max-[72px]:hidden">
          {event.format}
        </span>
        {client === undefined ? null : <ClientAvatar client={client} className="size-5" />}
      </span>
    </Button>
  )
}

export function StatusBadge({ status }: { readonly status: PieceStatus }): JSX.Element {
  const meta = STATUS[status]
  return (
    <Badge
      variant="secondary"
      className="h-6 flex-none rounded-full border-0 px-2 text-xs font-normal"
      style={{ color: meta.color, background: meta.background }}
    >
      {meta.label}
    </Badge>
  )
}

export function DayEventChip({ event, selected, onSelect }: EventChipProps): JSX.Element {
  const { client } = event
  return (
    <Button
      type="button"
      variant="ghost"
      data-slot-name="calendar-event"
      data-event-id={event.id}
      title={event.title}
      aria-pressed={selected}
      onClick={() => onSelect(event.id)}
      className={cn(
        CHIP_SURFACE,
        "items-center justify-start gap-3 px-3 py-2",
        chipState(selected),
      )}
    >
      <NetworkTile network={event.network} size={28} glyph={16} radius={7} />
      <span className="flex min-w-0 flex-1 flex-col gap-1 text-left">
        <span className="truncate text-sm font-medium text-foreground">{event.title}</span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-(--ink-250)">
          {client === undefined ? null : (
            <>
              <ClientAvatar client={client} className="size-5" />
              <span className="max-w-[160px] truncate text-[#A1A1AA]">{client.name}</span>
            </>
          )}
          <span className="truncate">{`${NETWORK_NAMES[event.network]} · ${event.format}`}</span>
        </span>
      </span>
      <StatusBadge status={event.status} />
    </Button>
  )
}
