import type { ErrorItem } from "@aivora/contracts"
import { CircleAlert, X } from "lucide-react"
import type { JSX } from "react"
import { useState } from "react"

import type { ProviderState } from "./provider-state"

const RESET_TIME = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" })

export function formatResetTime(iso: string): string {
  const time = Date.parse(iso)
  return Number.isFinite(time) ? RESET_TIME.format(time) : iso
}

export function retryText(item: ErrorItem, now: number): string | null {
  const retry = item.retry
  if (retry === undefined) return null
  const base =
    retry.maxAttempts === undefined
      ? `Reintento ${retry.attempt}`
      : `Reintento ${retry.attempt} de ${retry.maxAttempts}`
  if (retry.retryDelayMs === undefined) return base
  const from = Date.parse(item.updatedAt)
  const remaining = Number.isFinite(from) ? from + retry.retryDelayMs - now : retry.retryDelayMs
  if (remaining <= 0) return base
  return `${base} · en ${Math.ceil(remaining / 1000)} s`
}

export function errorText(item: ErrorItem, providerName: string, now: number = Date.now()): string {
  const failure = item.failure
  if (failure.class === "usage_limit") {
    return failure.resetAt === undefined
      ? `${providerName} se quedó sin uso`
      : `${providerName} se quedó sin uso · se restablece ${formatResetTime(failure.resetAt)}`
  }
  return retryText(item, now) ?? failure.message
}

export function latestRunError(state: ProviderState, runId: string | null): ErrorItem | null {
  if (runId === null) return null
  let latest: ErrorItem | null = null
  for (const item of state.items) {
    if (item.type === "error" && item.runId === runId) latest = item
  }
  return latest
}

export const MODEL_NOT_FOUND = "modelNotFound"

export function rejectsModel(item: ErrorItem | null, model: string): boolean {
  return item?.failure.code === MODEL_NOT_FOUND && item.failure.message.includes(`«${model}»`)
}

export interface BannerAction {
  readonly label: string
  readonly onClick: () => void
}

export interface ErrorBannerViewProps {
  readonly text: string
  readonly action?: BannerAction
  readonly onDismiss?: () => void
}

export function ErrorBannerView({ text, action, onDismiss }: ErrorBannerViewProps): JSX.Element {
  return (
    <div
      role="alert"
      data-slot-name="error-banner"
      className="mb-2 flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm"
    >
      <CircleAlert aria-hidden="true" className="mt-2 size-4 shrink-0 text-destructive" />
      <p className="min-w-0 flex-1 py-1 text-(--ink-100)">{text}</p>
      {action === undefined ? null : (
        <button
          type="button"
          onClick={action.onClick}
          className="shrink-0 min-h-8 rounded-lg px-3 text-xs text-(--ink-200) hover:bg-surface-hover"
        >
          {action.label}
        </button>
      )}
      {onDismiss === undefined ? null : (
        <button
          type="button"
          aria-label="Descartar error"
          onClick={onDismiss}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-(--ink-250) hover:bg-surface-hover"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  )
}

export interface ErrorBannerProps {
  readonly state: ProviderState
  readonly runId: string | null
  readonly action?: BannerAction
}

export function ErrorBanner({ state, runId, action }: ErrorBannerProps): JSX.Element | null {
  const [dismissed, setDismissed] = useState<string | null>(null)
  const item = latestRunError(state, runId)
  if (item === null || item.id === dismissed) return null
  const name = state.provider?.displayName ?? "El proveedor"
  return (
    <ErrorBannerView
      text={errorText(item, name)}
      {...(action === undefined ? {} : { action })}
      onDismiss={() => setDismissed(item.id)}
    />
  )
}
