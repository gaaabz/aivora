import type { ProviderStatus } from "@aivora/contracts"
import { type JSX, useEffect, useState, useSyncExternalStore } from "react"

import { createProvidersStore, type ProvidersStore, readProvidersBridge } from "@/chat/providers"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { useTouch } from "@/lib/use-media"
import { cn } from "@/lib/utils"

import { ProviderLogo } from "./provider-logo"
import { type MeasuredWindow, remainingOf, type UsageAccount, UsageCardBody } from "./usage-card"
import { UsageRing } from "./usage-ring"

export const USAGE_POLL_MS = 60_000
export const USAGE_OLD_MS = 15 * 60_000

export function usageAccountsOf(
  providers: readonly ProviderStatus[],
  now: number,
): readonly UsageAccount[] {
  return providers.flatMap(({ id, instanceId, displayName, enabled, auth, usage }) => {
    if (id !== "claude" && id !== "codex") return []
    const connected = auth === "authenticated" || (auth === "unknown" && usage !== undefined)
    if (!enabled || !connected) return []
    const windows = (usage?.limits ?? []).filter(
      (window): window is MeasuredWindow => window.usedPercent !== undefined,
    )
    const old =
      usage !== undefined &&
      (now - Date.parse(usage.checkedAt) > USAGE_OLD_MS ||
        windows.some(({ resetsAt }) => resetsAt !== undefined && Date.parse(resetsAt) <= now))
    return [
      {
        instanceId,
        provider: id,
        name: displayName,
        windows,
        old,
        ...(usage === undefined ? {} : { checkedAt: usage.checkedAt }),
      },
    ]
  })
}

function labelOf({ name, windows, old }: UsageAccount): string {
  if (windows.length === 0) return `Uso de ${name}: sin datos todavía`
  return old ? `Uso de ${name}: dato antiguo` : `Uso de ${name}`
}

function AccountRing({
  account,
  now,
}: {
  readonly account: UsageAccount
  readonly now: number
}): JSX.Element {
  const [primary, secondary] = account.windows
  const touch = useTouch()
  const [open, setOpen] = useState(false)
  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={80} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label={labelOf(account)}
          onClick={() => {
            if (touch) setOpen(true)
          }}
          className={cn(
            "touch-target flex size-10 cursor-default items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            account.old && "opacity-50",
          )}
        >
          <UsageRing
            primary={primary === undefined ? null : remainingOf(primary)}
            secondary={secondary === undefined ? null : remainingOf(secondary)}
          >
            <ProviderLogo provider={account.provider} size={12} tile={false} />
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
        <UsageCardBody account={account} now={now} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function UsageRingsView({
  providers,
  now,
}: {
  readonly providers: readonly ProviderStatus[]
  readonly now: number
}): JSX.Element {
  return (
    <>
      {usageAccountsOf(providers, now).map((account) => (
        <AccountRing key={account.instanceId} account={account} now={now} />
      ))}
    </>
  )
}

export function pollUsage(store: Pick<ProvidersStore, "load">): () => void {
  void store.load()
  const timer = setInterval(() => void store.load(), USAGE_POLL_MS)
  return () => clearInterval(timer)
}

export function UsageRings(): JSX.Element {
  const [store] = useState(() =>
    createProvidersStore(readProvidersBridge((globalThis as { aivora?: unknown }).aivora)),
  )
  const { providers } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => pollUsage(store), [store])
  return <UsageRingsView providers={providers} now={Date.now()} />
}
