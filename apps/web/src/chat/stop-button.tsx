import { Square } from "lucide-react"
import type { JSX } from "react"

import type { StopPhase } from "./use-turn-controls"

export interface StopButtonCopy {
  readonly ariaLabel: string
  readonly tooltip: string
  readonly disabled: boolean
}

const STOP_BACKGROUND = "Detener trabajo en segundo plano"

export function stopButtonCopy(phase: StopPhase, background = false): StopButtonCopy {
  if (phase === "pending")
    return { ariaLabel: "Deteniendo", tooltip: "Deteniendo…", disabled: true }
  if (background) return { ariaLabel: STOP_BACKGROUND, tooltip: STOP_BACKGROUND, disabled: false }
  return { ariaLabel: "Detener generación", tooltip: "Interrumpir", disabled: false }
}

export interface StopButtonProps {
  readonly phase: StopPhase
  readonly onStop: () => void
  readonly background?: boolean
}

export function StopButton({ phase, onStop, background = false }: StopButtonProps): JSX.Element {
  const copy = stopButtonCopy(phase, background)
  return (
    <button
      type="button"
      data-slot-name="composer-stop"
      data-phase={phase}
      aria-label={copy.ariaLabel}
      title={copy.tooltip}
      disabled={copy.disabled}
      onClick={onStop}
      className="flex size-8 items-center justify-center rounded-[9px] bg-(--ink-150) text-(--ink-900) transition-opacity hover:opacity-90 disabled:opacity-60"
    >
      <Square aria-hidden="true" fill="currentColor" className="size-3" />
    </button>
  )
}
