import type { UsageLimitWindow } from "@aivora/contracts"
import { type JSX, useState } from "react"

import { useLiveChat } from "@/chat/live-chat"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { useTouch } from "@/lib/use-media"

import { type Provider, ProviderLogo } from "./provider-logo"
import { type MeasuredWindow, remainingOf, UsageCardBody, type UsageProvider } from "./usage-card"
import { UsageRing } from "./usage-ring"

const NAMES: Readonly<Partial<Record<string, readonly [Provider, string]>>> = {
  claude: ["claude", "Claude"],
  codex: ["codex", "Codex"],
}

export function usageOf(
  providerId: string | undefined,
  limits: readonly UsageLimitWindow[],
): UsageProvider | null {
  const windows = limits.filter(
    (window): window is MeasuredWindow => window.usedPercent !== undefined,
  )
  const known = NAMES[providerId ?? ""]
  return known === undefined || windows.length === 0
    ? null
    : { id: known[0], name: known[1], windows }
}

export function UsageRingsView({ usage }: { readonly usage: UsageProvider }): JSX.Element | null {
  const [primary, secondary] = usage.windows
  const touch = useTouch()
  const [open, setOpen] = useState(false)
  if (primary === undefined) return null
  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={80} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label={`Uso de ${usage.name}`}
          onClick={() => {
            if (touch) setOpen(true)
          }}
          className="touch-target flex size-10 cursor-default items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <UsageRing
            primary={remainingOf(primary)}
            secondary={secondary === undefined ? null : remainingOf(secondary)}
          >
            <ProviderLogo provider={usage.id} size={12} tile={false} />
          </UsageRing>
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        side="right"
        align="end"
        sideOffset={12}
        alignOffset={-4}
        className="w-80 rounded-xl border-white/[0.09] bg-surface-card p-4 shadow-popover"
      >
        <UsageCardBody provider={usage} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function UsageRings(): JSX.Element | null {
  const { provider } = useLiveChat()
  const run = provider.runs[provider.runOrder.at(-1) ?? ""]
  const usage = usageOf(run?.providerId, provider.limits)
  return usage === null ? null : <UsageRingsView usage={usage} />
}
