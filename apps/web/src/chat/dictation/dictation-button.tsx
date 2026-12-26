import { DICTATION_SECONDS } from "@aivora/contracts"
import { Mic, Square, X } from "lucide-react"
import type { JSX } from "react"

import { PromptInputButton } from "@/components/ai-elements/prompt-input"

import type { DictationControls } from "./use-dictation"

const BUTTON_CLASS = "size-8 rounded-lg text-(--ink-200) hover:bg-surface-hover"

export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export function DictationButton({
  controls: { phase, seconds, start, finish, discard },
  disabled,
}: {
  readonly controls: DictationControls
  readonly disabled: boolean
}): JSX.Element {
  if (phase === "idle") {
    return (
      <PromptInputButton
        title="Dictar"
        aria-label="Dictar"
        disabled={disabled}
        onClick={start}
        className={BUTTON_CLASS}
      >
        <Mic strokeWidth={1.8} aria-hidden="true" className="size-4" />
      </PromptInputButton>
    )
  }
  return (
    <div className="flex flex-none items-center gap-1">
      {phase === "recording" ? (
        <PromptInputButton
          title="Terminar y escribir el texto"
          aria-label="Terminar el dictado"
          onClick={finish}
          className="size-8 rounded-lg text-brand hover:bg-surface-hover"
        >
          <Square strokeWidth={2} aria-hidden="true" className="size-3 fill-current" />
        </PromptInputButton>
      ) : null}
      <span className="text-xs whitespace-nowrap text-(--ink-200)">
        <span role="status">
          {phase === "recording"
            ? "Grabando"
            : phase === "starting"
              ? "Abriendo el micrófono…"
              : "Escribiendo el texto…"}
        </span>
        {phase === "recording" ? ` ${clock(seconds)} / ${clock(DICTATION_SECONDS)}` : null}
      </span>
      <PromptInputButton
        title="Descartar el dictado"
        aria-label="Descartar el dictado"
        onClick={discard}
        className={BUTTON_CLASS}
      >
        <X strokeWidth={1.8} aria-hidden="true" className="size-4" />
      </PromptInputButton>
    </div>
  )
}
