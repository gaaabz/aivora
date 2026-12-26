import type { JSX } from "react"

import { NetworkTile } from "@/chat/network-tile"
import { ClientAvatar } from "@/clients/client-avatar"
import { Badge } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"

import { STATUS } from "../calendar-model"
import { STATUS_ICONS } from "../status-icons"
import { listRows } from "./list-model"
import type { CalendarBodyProps } from "./view-props"

const HEADERS = [
  { label: "Fecha", width: 80 },
  { label: "Hora", width: 64 },
  { label: "", width: 32 },
  { label: "Pieza" },
  { label: "Formato", width: 150 },
  { label: "Estado", width: 156 },
] as const

export function ListView({ anchor, events, selectedId, onSelect }: CalendarBodyProps): JSX.Element {
  const rows = listRows(anchor, events)

  return (
    <div
      className="flex-1 self-start overflow-x-auto rounded-xl border border-white/[0.07] bg-[#0F0F11]"
      data-slot-name="calendar-body"
      data-calendar-view="lista"
    >
      <Table className="table-fixed text-sm">
        <TableHeader>
          <TableRow className="h-10 border-white/[0.07] bg-[#141416] hover:bg-[#141416]">
            {HEADERS.map((header) => (
              <TableHead
                key={header.label || "network"}
                className={cn(
                  "h-10 px-2 font-medium text-(--ink-250) text-xs first:pl-4 last:pr-4",
                  header.label === "Formato" && "max-[1200px]:hidden",
                )}
                style={"width" in header ? { width: header.width + 16 } : undefined}
              >
                {header.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={HEADERS.length} className="py-12 text-center text-(--ink-250)">
                Sin publicaciones este mes.
              </TableCell>
            </TableRow>
          ) : (
            rows.map(({ dayLabel, event: row }) => {
              const status = STATUS[row.status]
              const StatusIcon = STATUS_ICONS[row.status]
              const selected = selectedId === row.id
              return (
                <TableRow
                  key={row.id}
                  data-calendar-row={row.id}
                  data-state={selected ? "selected" : undefined}
                  onClick={() => onSelect(row.id)}
                  className={cn(
                    "h-12 cursor-pointer border-white/[0.05] hover:bg-[#151517]",
                    selected && "bg-[#17171A]",
                  )}
                >
                  <TableCell className="px-2 pl-4 text-[#D4D4D8]">{dayLabel}</TableCell>
                  <TableCell className="px-2 font-mono text-[#A1A1AA] text-xs">
                    {row.time}
                  </TableCell>
                  <TableCell className="px-2">
                    <NetworkTile network={row.network} size={22} glyph={13} radius={6} />
                  </TableCell>
                  <TableCell className="px-2">
                    <span className="flex min-w-0 items-center gap-2">
                      {row.client ? (
                        <span title={row.client.name}>
                          <ClientAvatar client={row.client} />
                        </span>
                      ) : null}
                      <button
                        type="button"
                        data-slot-name="calendar-event"
                        data-event-id={row.id}
                        aria-pressed={selected}
                        title={row.title}
                        className="min-w-0 truncate rounded-sm text-left font-medium text-[#EDEDEF] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {row.title}
                      </button>
                    </span>
                  </TableCell>
                  <TableCell className="px-2 text-(--ink-250) text-xs max-[1200px]:hidden">
                    {row.format}
                  </TableCell>
                  <TableCell className="px-2 pr-4">
                    <Badge
                      className="h-6 gap-1 rounded-full border-0 px-2 font-normal text-xs"
                      style={{ color: status.color, background: status.background }}
                    >
                      <StatusIcon aria-hidden="true" className="size-3" />
                      {status.label}
                    </Badge>
                  </TableCell>
                </TableRow>
              )
            })
          )}
        </TableBody>
      </Table>
    </div>
  )
}
