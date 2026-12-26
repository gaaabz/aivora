import type { UserInputAnswers, UserQuestion } from "@aivora/contracts"

import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
  resolvePendingUserInputAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@/vendor/t3code/pendingUserInput"

export interface AskState {
  readonly step: number
  readonly drafts: Readonly<Record<string, PendingUserInputDraftAnswer>>
}

export interface AskAdvance {
  readonly state: AskState
  readonly answers: UserInputAnswers | null
}

export function initialAsk(questions: readonly UserQuestion[]): AskState {
  const drafts: Record<string, PendingUserInputDraftAnswer> = {}
  for (const question of questions) {
    if (question.initialAnswer !== undefined)
      drafts[question.id] = { customAnswer: question.initialAnswer }
  }
  return { step: 0, drafts }
}

export function currentQuestion(
  questions: readonly UserQuestion[],
  state: AskState,
): UserQuestion | undefined {
  return questions[state.step]
}

export function optionValue(option: UserQuestion["options"][number]): string {
  return option.value ?? option.label
}

function withDraft(
  state: AskState,
  question: UserQuestion,
  draft: PendingUserInputDraftAnswer,
): AskState {
  return { ...state, drafts: { ...state.drafts, [question.id]: draft } }
}

export function isOptionSelected(
  question: UserQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  option: number,
): boolean {
  const candidate = question.options[option]
  return (
    candidate !== undefined &&
    isPendingUserInputOptionSelected(question, draft, optionValue(candidate))
  )
}

export function canAdvance(questions: readonly UserQuestion[], state: AskState): boolean {
  const question = currentQuestion(questions, state)
  if (question === undefined) return false
  return (
    question.required === false ||
    resolvePendingUserInputAnswer(question, state.drafts[question.id]) !== null
  )
}

export function pickOption(
  questions: readonly UserQuestion[],
  state: AskState,
  option: number,
): AskState {
  const question = currentQuestion(questions, state)
  const candidate = question?.options[option]
  if (question === undefined || candidate === undefined) return state
  return withDraft(
    state,
    question,
    togglePendingUserInputOptionSelection(
      question,
      state.drafts[question.id],
      optionValue(candidate),
    ),
  )
}

export function typeOther(
  questions: readonly UserQuestion[],
  state: AskState,
  text: string,
): AskState {
  const question = currentQuestion(questions, state)
  if (question === undefined || question.allowCustomAnswer === false) return state
  return withDraft(
    state,
    question,
    setPendingUserInputCustomAnswer(question, state.drafts[question.id], text),
  )
}

export function pressedDigit(
  event: Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  typing: boolean,
): number | null {
  if (event.ctrlKey || event.metaKey || event.altKey !== typing) return null
  if (typing && event.shiftKey) return null
  const digit = typing ? /^Digit([1-9])$/.exec(event.code)?.[1] : /^[1-9]$/.exec(event.key)?.[0]
  return digit === undefined ? null : Number(digit)
}

export function goBack(state: AskState): AskState {
  return { ...state, step: Math.max(0, state.step - 1) }
}

export function primaryLabel(questions: readonly UserQuestion[], state: AskState): string {
  if (questions.length === 1) return "Enviar respuesta"
  return state.step >= questions.length - 1 ? "Enviar respuestas" : "Siguiente"
}

export function primaryAction(questions: readonly UserQuestion[], state: AskState): AskAdvance {
  if (!canAdvance(questions, state)) return { state, answers: null }
  if (state.step < questions.length - 1) {
    return { state: { ...state, step: state.step + 1 }, answers: null }
  }
  const answers = buildPendingUserInputAnswers(questions, { ...state.drafts })
  return { state, answers }
}

export function answerText(answer: string | readonly string[]): string {
  return typeof answer === "string" ? answer : answer.join(", ")
}

export function chosenOptions(
  question: UserQuestion,
  answer: string | readonly string[],
): readonly UserQuestion["options"][number][] {
  return question.options.filter((option) => [answer].flat().includes(optionValue(option)))
}
