import type { UsageLimitWindow } from "@aivora/contracts"
import { Gauge } from "lucide-react"
import type { JSX } from "react"

import { limitLine } from "@/chat/usage-limits"
import { Progress } from "@/components/ui/progress"
import { cn } from "@/lib/utils"
import { timeAgo } from "@/settings/provider-status-model"

import { type Provider, ProviderLogo } from "./provider-logo"

export interface MeasuredWindow extends UsageLimitWindow {
  readonly usedPercent: number
}

export interface UsageAccount {
  readonly instanceId: string
  readonly provider: Provider
  readonly name: string
  readonly windows: readonly MeasuredWindow[]
  readonly checkedAt?: string
  readonly old: boolean
}

export function remainingOf({ usedPercent }: MeasuredWindow): number {
  return Math.min(100, Math.max(0, 100 - Math.round(usedPercent)))
}

function UsageRowView({ window }: { readonly window: MeasuredWindow }): JSX.Element {
  const remaining = remainingOf(window)
  const { label, reset } = limitLine(window)
  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-semibold text-foreground">{`${remaining} % restante`}</span>
      </div>
      <Progress
        value={remaining}
        aria-label={label}
        aria-valuenow={remaining}
        className={cn(
          "h-1 bg-(--ink-400)",
          remaining < 25
            ? "[&>[data-slot=progress-indicator]]:bg-danger"
            : "[&>[data-slot=progress-indicator]]:bg-foreground",
        )}
      />
      {reset === null ? null : <span className="text-(--ink-250)">{reset}</span>}
    </div>
  )
}

export function UsageCardBody({
  account: { provider, name, windows, checkedAt, old },
  now,
}: {
  readonly account: UsageAccount
  readonly now: number
}): JSX.Element {
  const ago = timeAgo(checkedAt, now)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Gauge strokeWidth={2} aria-hidden="true" className="size-4" />
        Uso de {name}
        <ProviderLogo provider={provider} size={16} tile={false} />
      </div>
      {windows.map((window) => (
        <UsageRowView key={window.label} window={window} />
      ))}
      {windows.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">Sin datos todavía</p>
      ) : ago === undefined ? null : (
        <p className={cn("m-0 text-xs", old ? "text-warning" : "text-(--ink-250)")}>
          {old ? `Dato antiguo · actualizado ${ago}` : `Actualizado ${ago}`}
        </p>
      )}
    </div>
  )
}
