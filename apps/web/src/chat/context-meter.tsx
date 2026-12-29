import type { ContextUsage, UsageLimitWindow } from "@aivora/contracts"
import { type JSX, useState } from "react"

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useTouch } from "@/lib/use-media"
import { formatContextWindowTokens } from "@/vendor/t3code/contextWindow"

import { UsageLimits } from "./usage-limits"

export type MeterTone = "normal" | "warning" | "danger"

export interface ContextMeterModel {
  readonly percent: number | null
  readonly tone: MeterTone
  readonly label: string
  readonly thresholdPercent: number | null
}

export function meterTone(percent: number | null): MeterTone {
  if (percent === null) return "normal"
  if (percent >= 95) return "danger"
  if (percent >= 80) return "warning"
  return "normal"
}

export function contextMeterOf(
  usage: ContextUsage | null,
  reportsContextWindow: boolean,
): ContextMeterModel | null {
  if (!reportsContextWindow || usage === null) return null
  const used = formatContextWindowTokens(usage.usedTokens)
  const max = usage.maxTokens
  if (max === undefined || max <= 0) {
    return { percent: null, tone: "normal", label: `${used} tokens`, thresholdPercent: null }
  }
  const percent = Math.min(100, (usage.usedTokens / max) * 100)
  return {
    percent,
    tone: meterTone(percent),
    label: `${used} de ${formatContextWindowTokens(max)} tokens de contexto (${Math.round(percent)} %)`,
    thresholdPercent:
      usage.autoCompactThreshold === undefined
        ? null
        : Math.min(100, (usage.autoCompactThreshold / max) * 100),
  }
}

const RADIUS = 7
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
const TONE_STROKE: Readonly<Record<MeterTone, string>> = {
  normal: "stroke-(--ink-200)",
  warning: "stroke-amber-500",
  danger: "stroke-destructive",
}

export function ContextRing({ model }: { readonly model: ContextMeterModel }): JSX.Element {
  const percent = model.percent ?? 0
  const threshold = model.thresholdPercent
  const angle = threshold === null ? 0 : (threshold / 100) * 2 * Math.PI - Math.PI / 2
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" data-tone={model.tone} className="size-5">
      <circle cx="9" cy="9" r={RADIUS} fill="none" strokeWidth="2" className="stroke-(--ink-500)" />
      <circle
        cx="9"
        cy="9"
        r={RADIUS}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${(percent / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
        transform="rotate(-90 9 9)"
        className={TONE_STROKE[model.tone]}
      />
      {threshold === null ? null : (
        <circle
          data-slot-name="auto-compact-mark"
          cx={9 + RADIUS * Math.cos(angle)}
          cy={9 + RADIUS * Math.sin(angle)}
          r="1.2"
          className="fill-(--ink-100)"
        />
      )}
    </svg>
  )
}

export interface ContextMeterProps {
  readonly usage: ContextUsage | null
  readonly reportsContextWindow: boolean
  readonly limits: readonly UsageLimitWindow[]
}

export function ContextMeter({
  usage,
  reportsContextWindow,
  limits,
}: ContextMeterProps): JSX.Element | null {
  const model = contextMeterOf(usage, reportsContextWindow)
  const touch = useTouch()
  const [open, setOpen] = useState(false)
  if (model === null) return null
  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          asChild
          onClick={(event) => {
            if (!touch) return
            event.preventDefault()
            setOpen(true)
          }}
        >
          <span
            role="img"
            aria-label={model.label}
            data-slot-name="context-meter"
            className="touch-target flex size-8 items-center justify-center"
          >
            <ContextRing model={model} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="flex flex-col gap-2">
          <span>{model.label}</span>
          <UsageLimits limits={limits} />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
