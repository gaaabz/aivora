import type { PieceNetwork } from "@aivora/contracts"
import type { JSX } from "react"

import { NETWORK_NAMES, NetworkTile } from "@/chat/network-tile"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { toggled } from "./calendar-filters"
import type { CalendarEvent } from "./calendar-model"

export interface NetworkFiltersProps {
  readonly networks: readonly PieceNetwork[]
  readonly events: readonly CalendarEvent[]
  readonly hidden: readonly PieceNetwork[]
  readonly onChange: (hidden: readonly PieceNetwork[]) => void
}

export function NetworkFilters({
  networks,
  events,
  hidden,
  onChange,
}: NetworkFiltersProps): JSX.Element {
  return (
    <fieldset aria-label="Redes" className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
      {networks.map((network) => {
        const shown = !hidden.includes(network)
        return (
          <Button
            key={network}
            type="button"
            variant="outline"
            size="xs"
            aria-pressed={shown}
            title={`Filtrar ${NETWORK_NAMES[network]}`}
            onClick={() => onChange(toggled(hidden, network))}
            className={cn(
              "h-8 gap-2 rounded-full pr-3 pl-2 font-normal text-(--ink-150)",
              shown ? "bg-surface-control" : "bg-transparent opacity-50",
            )}
          >
            <NetworkTile network={network} size={16} glyph={10} radius={5} />
            <span className="@max-[960px]:sr-only">{NETWORK_NAMES[network]}</span>
            <span className="text-(--ink-250)">
              {events.filter((event) => event.network === network).length}
            </span>
          </Button>
        )
      })}
    </fieldset>
  )
}
