import type { ProviderId } from "@aivora/contracts"
import { Star } from "lucide-react"
import type { JSX } from "react"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ProviderLogo } from "@/layout/provider-logo"
import { cn } from "@/lib/utils"
import type { ModelTabId, PickerTab } from "./model-picker"

const ITEM = 36
const GAP = 4
const PADDING = 4
const SEPARATOR = 1
const INDICATOR = 20

export function Logo({ provider, size }: { provider: ProviderId; size: number }): JSX.Element {
  if (provider === "claude" || provider === "codex") {
    return <ProviderLogo provider={provider} size={size} tile={false} />
  }
  return (
    <span aria-hidden="true" className="text-sm font-medium text-(--ink-200) uppercase">
      {provider.charAt(0)}
    </span>
  )
}

function indicatorTop(index: number): number {
  const separator = index > 0 ? SEPARATOR + GAP : 0
  return PADDING + index * (ITEM + GAP) + separator + (ITEM - INDICATOR) / 2
}

export interface ModelPickerRailProps {
  readonly tabs: readonly PickerTab[]
  readonly tab: ModelTabId
  readonly onTab: (tab: ModelTabId) => void
}

export function ModelPickerRail({ tabs, tab, onTab }: ModelPickerRailProps): JSX.Element {
  const active = Math.max(
    0,
    tabs.findIndex((item) => item.id === tab),
  )
  return (
    <div
      role="tablist"
      aria-orientation="vertical"
      aria-label="Proveedores"
      data-slot-name="model-picker-rail"
      className="relative flex w-11 flex-none flex-col items-center gap-1 border-r border-line-1 p-1"
    >
      <span
        data-slot-name="rail-indicator"
        aria-hidden="true"
        className="pointer-events-none absolute right-1 z-10 h-5 w-[3px] rounded-full bg-brand transition-[top] duration-200 ease-out"
        style={{ top: `${String(indicatorTop(active))}px` }}
      />
      {tabs.map((item, index) => (
        <div key={item.id} className="contents">
          {index === 1 ? (
            <span aria-hidden="true" className="h-px w-full flex-none bg-line-2" />
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex flex-none">
                <button
                  type="button"
                  role="tab"
                  aria-selected={item.id === tab}
                  aria-label={item.tooltip}
                  disabled={item.disabled}
                  onClick={() => onTab(item.id)}
                  className={cn(
                    "touch-target flex size-9 flex-none items-center justify-center rounded-md outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring",
                    item.dimmed ? "opacity-50" : "",
                    item.disabled ? "cursor-not-allowed" : "",
                  )}
                >
                  {item.id === "fav" ? (
                    <Star
                      strokeWidth={1.5}
                      aria-hidden="true"
                      fill="currentColor"
                      className={cn(
                        "size-5",
                        tab === "fav" ? "text-(--ink-50)" : "text-(--ink-250)",
                      )}
                    />
                  ) : (
                    <Logo provider={item.id} size={20} />
                  )}
                </button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="left" className="max-w-64">
              {item.tooltip}
            </TooltipContent>
          </Tooltip>
        </div>
      ))}
    </div>
  )
}
