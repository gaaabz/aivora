import type { ProviderId, TurnItemBase, UserInputAnswers, UserQuestion } from "@aivora/contracts"
import type { ProviderEventBody } from "./adapter.ts"
import type { RequestBroker } from "./request-broker.ts"

export interface QuestionContext {
  readonly threadId: string
  readonly provider: ProviderId
  readonly broker: RequestBroker
  readonly emit: (body: ProviderEventBody) => void
  readonly itemBase: (id: string) => Omit<TurnItemBase, "status">
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isAnswers(value: unknown): value is UserInputAnswers {
  if (!isRecord(value)) return false
  return Object.values(value).every(
    (answer) =>
      typeof answer === "string" ||
      (Array.isArray(answer) && answer.every((part) => typeof part === "string")),
  )
}

export function isQuestionResponse(value: unknown): value is { answers: UserInputAnswers } {
  return isRecord(value) && isAnswers(value.answers)
}

export async function askQuestions(
  context: QuestionContext,
  requestId: string,
  questions: readonly UserQuestion[],
  signal: AbortSignal,
): Promise<UserInputAnswers | null> {
  const pending = context.broker.open({
    threadId: context.threadId,
    provider: context.provider,
    item: {
      ...context.itemBase(requestId),
      status: "waiting",
      type: "user_input_request",
      requestId,
      questions,
    },
    emit: context.emit,
    signal,
    validate: isQuestionResponse,
    complete: (item, response) =>
      item.type === "user_input_request" && isQuestionResponse(response)
        ? { ...item, answers: response.answers }
        : item,
  })
  const outcome = await pending.outcome
  if (outcome.kind !== "resolved" || !isQuestionResponse(outcome.response)) return null
  return outcome.response.answers
}
