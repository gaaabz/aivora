import type { ProviderStatus } from "@aivora/contracts"
import { AlertTriangle, RefreshCw, X } from "lucide-react"
import type { JSX } from "react"
import { useState } from "react"

import { cn } from "@/lib/utils"

import {
  dismissBanner,
  isBannerDismissed,
  type ProviderBanner as ProviderBannerModel,
  providerBannerOf,
} from "./provider-banner-model"

export interface ProviderBannerViewProps {
  readonly banner: ProviderBannerModel
  readonly refreshing: boolean
  readonly onRefresh: () => void
  readonly onDismiss: () => void
}

export function ProviderBannerView({
  banner,
  refreshing,
  onRefresh,
  onDismiss,
}: ProviderBannerViewProps): JSX.Element {
  return (
    <div
      role={banner.role}
      data-slot-name="provider-banner"
      data-tone={banner.tone}
      className={cn(
        "mx-auto mb-2 flex w-full max-w-[640px] items-start gap-3 rounded-xl border px-4 py-3 text-sm backdrop-blur-md",
        banner.tone === "error"
          ? "border-destructive/40 bg-destructive/10"
          : "border-amber-500/40 bg-amber-500/10",
      )}
    >
      <AlertTriangle
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          banner.tone === "error" ? "text-destructive" : "text-amber-500",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-(--ink-100)">{banner.title}</p>
        <p className="text-xs text-(--ink-250)">{banner.text}</p>
      </div>
      <button
        type="button"
        disabled={refreshing}
        onClick={onRefresh}
        className="touch-target flex shrink-0 items-center gap-2 rounded-lg px-2 py-1 text-xs text-(--ink-200) hover:bg-surface-hover disabled:opacity-60"
      >
        <RefreshCw aria-hidden="true" className={cn("size-3", refreshing ? "animate-spin" : "")} />
        {refreshing ? "Actualizando…" : "Actualizar"}
      </button>
      <button
        type="button"
        aria-label={banner.dismissLabel}
        onClick={onDismiss}
        className="touch-target flex size-6 shrink-0 items-center justify-center rounded-md text-(--ink-250) hover:bg-surface-hover"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  )
}

export interface ProviderBannerProps {
  readonly status: ProviderStatus | null
  readonly refresh: (providerId: ProviderStatus["id"]) => Promise<unknown>
}

export function ProviderBanner({ status, refresh }: ProviderBannerProps): JSX.Element | null {
  const [refreshing, setRefreshing] = useState(false)
  const [, setDismissals] = useState(0)
  const banner = providerBannerOf(status)
  if (banner === null || isBannerDismissed(banner.key)) return null
  const onRefresh = (): void => {
    if (refreshing) return
    setRefreshing(true)
    void refresh(banner.providerId)
      .catch(() => undefined)
      .finally(() => setRefreshing(false))
  }
  const onDismiss = (): void => {
    dismissBanner(banner.key)
    setDismissals((count) => count + 1)
  }
  return (
    <ProviderBannerView
      banner={banner}
      refreshing={refreshing}
      onRefresh={onRefresh}
      onDismiss={onDismiss}
    />
  )
}
