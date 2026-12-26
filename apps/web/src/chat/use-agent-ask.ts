import type { UserInputRequestItem, UserQuestion } from "@aivora/contracts"
import { useEffect, useRef, useState } from "react"

import {
  type AskState,
  canAdvance,
  currentQuestion,
  goBack,
  initialAsk,
  pickOption,
  primaryAction,
  typeOther,
} from "./ask-state"
import type { ProviderState } from "./provider-state"
import { type RespondToRequest, useRequestResponder } from "./use-request-responder"

const ADVANCE_MS = 200

export interface AgentAsk {
  readonly requestId: string
  readonly questions: readonly UserQuestion[]
  readonly state: AskState
  readonly text: string
  readonly answerable: boolean
  readonly customAllowed: boolean
  readonly isResponding: boolean
  readonly error: string | null
  readonly onPick: (option: number) => void
  readonly onOther: (text: string) => void
  readonly onBack: () => void
  readonly onPrimary: () => void
  readonly onDismiss: () => void
}

export interface AgentAskStatus {
  readonly ask: AgentAsk | null
  readonly lost: boolean
}

export function pendingQuestion(state: ProviderState): UserInputRequestItem | undefined {
  return state.items.find(
    (item): item is UserInputRequestItem =>
      item.type === "user_input_request" &&
      item.status === "waiting" &&
      item.answers === undefined &&
      item.questions.length > 0,
  )
}

export function useAgentAsk(
  request: UserInputRequestItem | undefined,
  respond: RespondToRequest,
): AgentAskStatus {
  const requestId = request?.requestId ?? ""
  const questions = request?.questions ?? []
  const [states, setStates] = useState<Readonly<Record<string, AskState>>>({})
  const responder = useRequestResponder({ requestId, respond })
  const state = states[requestId] ?? initialAsk(questions)
  const latest = useRef({ requestId, state })
  latest.current = { requestId, state }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const question = currentQuestion(questions, state)
  if (question === undefined || responder.phase === "resolved" || responder.phase === "not_live") {
    return { ask: null, lost: responder.phase === "not_live" }
  }

  const apply = (next: AskState): void => {
    clearTimeout(timer.current)
    latest.current = { requestId, state: next }
    setStates((previous) => ({ ...previous, [requestId]: next }))
  }
  const advance = (): void => {
    if (latest.current.requestId !== requestId) return
    const { state: next, answers } = primaryAction(questions, latest.current.state)
    if (answers === null) apply(next)
    else void responder.submit({ kind: "answers", answers })
  }

  const ask: AgentAsk = {
    requestId,
    questions,
    state,
    text: state.drafts[question.id]?.customAnswer ?? "",
    answerable: canAdvance(questions, state),
    customAllowed: question.allowCustomAnswer !== false,
    isResponding: responder.isResponding,
    error: responder.error,
    onPick: (option) => {
      apply(pickOption(questions, latest.current.state, option))
      if (question.multiSelect !== true) timer.current = setTimeout(advance, ADVANCE_MS)
    },
    onOther: (text) => apply(typeOther(questions, latest.current.state, text)),
    onBack: () => apply(goBack(latest.current.state)),
    onPrimary: () => {
      clearTimeout(timer.current)
      advance()
    },
    onDismiss: () => {
      clearTimeout(timer.current)
      void responder.submit({ kind: "cancel" })
    },
  }
  return { ask, lost: false }
}
