import type { ComposerFile } from "./attachments"
import { canSend, type PromptBridge, type PromptTurn, sendPrompt } from "./send"

export type ComposerStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "refused"; readonly text: string }

export const IDLE: ComposerStatus = { kind: "idle" }
export const SENDING: ComposerStatus = { kind: "sending" }

export interface ComposerEffects {
  readonly begin: () => void
  readonly abort: () => void
  readonly appendLocal: (text: string) => void
  readonly clear: () => void
  readonly restore: (text: string) => void
  readonly setStatus: (status: ComposerStatus) => void
}

export function newThreadId(now: number = Date.now()): string {
  return `new-${String(now)}`
}

export async function submitComposer(
  text: string,
  bridge: PromptBridge | undefined,
  effects: ComposerEffects,
  files: readonly ComposerFile[] = [],
  turn?: PromptTurn,
): Promise<boolean> {
  if (!canSend(text)) return false

  effects.begin()

  if (bridge === undefined) {
    effects.appendLocal(text)
    effects.clear()
    effects.setStatus(IDLE)
    return true
  }

  effects.clear()
  effects.setStatus(SENDING)
  const answer = await sendPrompt(bridge, text, files, turn)
  if (answer.ok) {
    effects.setStatus({ kind: "note", text: answer.note })
    return true
  }
  effects.abort()
  effects.restore(text)
  effects.setStatus({ kind: "refused", text: answer.message })
  return false
}
