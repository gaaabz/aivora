import type { ApprovalDecision, UserInputAnswers } from "@aivora/contracts"
import { useMemo, useSyncExternalStore } from "react"

export type RequestResponse =
  | { readonly kind: "decision"; readonly decision: ApprovalDecision }
  | { readonly kind: "answers"; readonly answers: UserInputAnswers }
  | { readonly kind: "cancel" }

export type RespondError = "request_not_live" | "already_resolved" | "failed"

export type RespondResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: RespondError }

export type RespondToRequest = (
  requestId: string,
  response: RequestResponse,
) => Promise<RespondResult>

export type ResponderPhase = "idle" | "responding" | "resolved" | "not_live"

export interface ResponderState {
  readonly phase: ResponderPhase
  readonly response: RequestResponse | null
  readonly resolvedAt: number | null
  readonly error: string | null
}

export const NOT_LIVE_MESSAGE =
  "El proceso del proveedor ya no existe. Interrumpe o reinicia la ejecución para responder."

export const SEND_FAILED_MESSAGE = "No se pudo enviar la respuesta."

export interface RequestResponder {
  readonly getState: () => ResponderState
  readonly submit: (response: RequestResponse) => Promise<boolean>
  readonly subscribe: (listener: () => void) => () => void
}

export interface RequestResponderOptions {
  readonly requestId: string
  readonly respond: RespondToRequest
  readonly live?: boolean
  readonly now?: () => number
}

const IDLE: ResponderState = { phase: "idle", response: null, resolvedAt: null, error: null }
const NOT_LIVE: ResponderState = {
  phase: "not_live",
  response: null,
  resolvedAt: null,
  error: NOT_LIVE_MESSAGE,
}

export function createRequestResponder(options: RequestResponderOptions): RequestResponder {
  const now = options.now ?? Date.now
  const listeners = new Set<() => void>()
  let state: ResponderState = options.live === false ? NOT_LIVE : IDLE

  const set = (next: ResponderState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  const submit = async (response: RequestResponse): Promise<boolean> => {
    if (state.phase !== "idle") return false
    set({ phase: "responding", response, resolvedAt: null, error: null })
    let result: RespondResult
    try {
      result = await options.respond(options.requestId, response)
    } catch {
      result = { ok: false, error: "failed" }
    }
    if (result.ok || result.error === "already_resolved") {
      set({ phase: "resolved", response, resolvedAt: now(), error: null })
      return true
    }
    if (result.error === "request_not_live") {
      set(NOT_LIVE)
      return false
    }
    set({ ...IDLE, error: SEND_FAILED_MESSAGE })
    return false
  }

  return {
    getState: () => state,
    submit,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function useRequestResponder(options: RequestResponderOptions): ResponderState & {
  readonly isResponding: boolean
  readonly submit: RequestResponder["submit"]
} {
  const { requestId, respond, live, now } = options
  const responder = useMemo(
    () => createRequestResponder({ requestId, respond, live, now }),
    [requestId, respond, live, now],
  )
  const state = useSyncExternalStore(responder.subscribe, responder.getState, responder.getState)
  return { ...state, isResponding: state.phase === "responding", submit: responder.submit }
}
