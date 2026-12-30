/**
 * Sending, as the composer needs it: whether a text may go, what one submit does, and what the person
 * is told when it does not.
 *
 * `PromptOutcome` mirrors `apps/desktop/src/session-prompt.ts`'s `SessionPromptOutcome`, which mirrors
 * the backend's `TurnResult`. `window.d.ts` declares only `AivoraBridge`, so the prompt is read
 * structurally the way `./live-session` reads the follow: exactly one object with exactly one
 * `prompt` function, and nothing beside it.
 *
 * Every failure is a sentence here, never a thrown exception: a window without the desktop bridge, a
 * launch with no session, a session that refused the turn, a channel that closed between the ask and
 * the answer — each one leaves the text in the field and says why.
 */

import type {
  InteractionMode,
  ModelOptionValue,
  ModelSelection,
  PromptAttachment,
  PromptReference,
  ProviderId,
  RuntimeMode,
} from "@aivora/contracts"

import { type ComposerFile, toPromptAttachments } from "./attachments"

/** How a turn ended, in ACP's own vocabulary. Mirrored; never interpreted here. */
export interface PromptUsage {
  readonly tokens: number
  readonly costUsd: number
}

export interface PromptRefusal {
  readonly code: string
  readonly message: string
}

export type PromptOutcome =
  | { readonly ok: true; readonly stopReason: string; readonly usage: PromptUsage }
  | { readonly ok: false; readonly refusal: PromptRefusal }

/** The provider, model, options and modes the turn runs with, chosen in the composer. */
export interface PromptTurn {
  readonly providerId: ProviderId
  readonly instanceId?: string
  readonly model: string
  readonly options: readonly ModelOptionValue[]
  readonly runtimeMode: RuntimeMode
  readonly interactionMode: InteractionMode
  readonly threadId?: string
  readonly clientId?: string
  readonly references?: readonly PromptReference[]
}

export type PromptDispatch = "queue" | "steer"

export interface PromptOptions {
  readonly selection?: ModelSelection
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
  readonly dispatch?: PromptDispatch
  readonly threadId?: string
  readonly clientId?: string
  readonly references?: readonly PromptReference[]
}

export function promptOptionsOf(turn: PromptTurn, dispatch?: PromptDispatch): PromptOptions {
  return {
    selection: {
      provider: turn.providerId,
      ...(turn.instanceId === undefined ? {} : { instanceId: turn.instanceId }),
      model: turn.model,
      options: turn.options,
    },
    runtimeMode: turn.runtimeMode,
    interactionMode: turn.interactionMode,
    ...(dispatch === undefined ? {} : { dispatch }),
    ...(turn.threadId === undefined ? {} : { threadId: turn.threadId }),
    ...(turn.clientId === undefined ? {} : { clientId: turn.clientId }),
    ...(turn.references === undefined || turn.references.length === 0
      ? {}
      : { references: turn.references }),
  }
}

/** The window's one way to send a text: one method, no channel, no socket. */
export interface PromptBridge {
  prompt(
    text: string,
    attachments?: readonly PromptAttachment[],
    options?: PromptOptions,
  ): Promise<PromptOutcome>
}

/** What one submit answered: the note to draw, or the sentence that says why it did not go. */
export type SendAnswer =
  | { readonly ok: true; readonly note: string }
  | { readonly ok: false; readonly message: string }

/** The window has no desktop bridge: there is nothing to ask, so nothing was sent. */
export const NO_BRIDGE_MESSAGE =
  "Esta ventana no tiene el puente de escritorio: el mensaje no puede enviarse."

/** The ordinary case: the launch runs no agent, so there is no session to prompt. */
export const NO_SESSION_MESSAGE =
  "No hay ninguna sesión en ejecución: el mensaje no se envió. Se envía cuando un agente está corriendo."

/** A submit that carried no text: the field was blank, so the session was never asked. */
export const EMPTY_PROMPT_MESSAGE = "Escribí algo antes de enviar."

/** An answer this window cannot read is a refusal, never a success with nothing in it. */
const UNREADABLE_MESSAGE = "El envío falló: la sesión contestó algo que esta ventana no puede leer."

/**
 * The refusal codes the window words itself. Every other code is the session's own words.
 * `no_session_running` is not an error — it is the state of a launch that started no agent.
 */
const OWN_WORDS: Readonly<Record<string, string>> = {
  no_session_running: NO_SESSION_MESSAGE,
  malformed_request: EMPTY_PROMPT_MESSAGE,
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** A text may go when it carries something; whitespace alone is not a message. */
export function canSend(text: string): boolean {
  return text.trim().length > 0
}

/**
 * Whether one keypress submits. Enter alone does; Shift+Enter is the newline the field keeps, a
 * modifier belongs to a shortcut, and a composing IME's Enter belongs to the IME.
 */
export function isSubmitKey(event: {
  readonly key: string
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly isComposing: boolean
}): boolean {
  if (event.key !== "Enter") return false
  if (event.isComposing) return false
  return !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
}

/**
 * The prompt bridge, read structurally: the one object with one `prompt` function under `session`.
 * Anything else — no bridge, no `session`, a `prompt` that is not a function — is the window that
 * cannot send, and the composer says so instead of throwing when Enter is pressed.
 */
export function readPromptBridge(candidate: unknown): PromptBridge | undefined {
  if (!isRecord(candidate)) return undefined
  const { session } = candidate
  if (!isRecord(session)) return undefined
  if (typeof session.prompt !== "function") return undefined
  const prompt = session.prompt as (
    text: string,
    attachments?: readonly PromptAttachment[],
    options?: PromptOptions,
  ) => Promise<PromptOutcome>
  return {
    prompt: (text, attachments, options) => {
      if (options !== undefined) return prompt.call(session, text, attachments, options)
      return attachments === undefined
        ? prompt.call(session, text)
        : prompt.call(session, text, attachments)
    },
  }
}

/** The line a finished turn leaves behind: how it ended and what it spent. */
export function turnNote(outcome: {
  readonly stopReason: string
  readonly usage: PromptUsage
}): string {
  return `Turno completado (${outcome.stopReason}) · ${String(outcome.usage.tokens)} tokens`
}

/** A body is an outcome only when it carries the fields the composer draws. */
function outcomeOf(answer: unknown): PromptOutcome | undefined {
  if (!isRecord(answer)) return undefined
  if (answer.ok === true) {
    const { stopReason, usage } = answer
    if (typeof stopReason !== "string") return undefined
    if (!isRecord(usage)) return undefined
    const { tokens, costUsd } = usage
    if (typeof tokens !== "number" || typeof costUsd !== "number") return undefined
    return { ok: true, stopReason, usage: { tokens, costUsd } }
  }
  if (answer.ok === false) {
    const { refusal } = answer
    if (!isRecord(refusal)) return undefined
    const { code, message } = refusal
    if (typeof code !== "string" || typeof message !== "string") return undefined
    return { ok: false, refusal: { code, message } }
  }
  return undefined
}

/**
 * One submit. The text is sent verbatim — the field is the only place it was accepted, so nothing
 * here trims it into a different message — and the answer is always a `SendAnswer`: a blank text
 * never reaches the session, and neither a missing bridge nor a bridge that throws ever leaves the
 * composer with an unhandled rejection.
 */
export async function sendPrompt(
  bridge: PromptBridge | undefined,
  text: string,
  files: readonly ComposerFile[] = [],
  turn?: PromptTurn,
): Promise<SendAnswer> {
  if (!canSend(text)) return { ok: false, message: EMPTY_PROMPT_MESSAGE }
  if (bridge === undefined) return { ok: false, message: NO_BRIDGE_MESSAGE }

  let answer: unknown
  try {
    const attachments = files.length === 0 ? undefined : toPromptAttachments(files)
    if (turn !== undefined) answer = await bridge.prompt(text, attachments, promptOptionsOf(turn))
    else if (attachments === undefined) answer = await bridge.prompt(text)
    else answer = await bridge.prompt(text, attachments)
  } catch (error) {
    return { ok: false, message: `El envío falló: ${messageOf(error)}` }
  }

  const outcome = outcomeOf(answer)
  if (outcome === undefined) return { ok: false, message: UNREADABLE_MESSAGE }
  if (outcome.ok) return { ok: true, note: turnNote(outcome) }
  return { ok: false, message: OWN_WORDS[outcome.refusal.code] ?? outcome.refusal.message }
}
