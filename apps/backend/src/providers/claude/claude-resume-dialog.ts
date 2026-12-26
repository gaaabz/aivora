import type { UserQuestion } from "@aivora/contracts"
import type { OnUserDialog, UserDialogResult } from "@anthropic-ai/claude-agent-sdk"
import { askQuestions, type QuestionContext } from "../ask-questions.ts"

export const RESUME_DIALOG_KIND = "resume_return"
export const RESUME_HEADER = "Resume session"
export const RESUME_COMPACT_ANSWER = "Compact and continue"
export const RESUME_KEEP_ANSWER = "Keep full history"
export const RESUME_NEVER_ANSWER = "Don't ask again"

export type IdleCompaction = "ask" | "off"

export interface ClaudeResumeDialogContext extends QuestionContext {
  readonly idleCompaction: () => IdleCompaction
  readonly disableIdleCompaction: () => void
}

const NUMBER_FORMAT = new Intl.NumberFormat("en-US")

export function formatSessionAge(minutes: number): string {
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function resumeQuestionText(minutes: number, tokens: number): string {
  return `This session is ${formatSessionAge(minutes)} old and uses ${NUMBER_FORMAT.format(tokens)} tokens. Compact it before continuing?`
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0
}

function resumeQuestion(minutes: number, tokens: number): UserQuestion {
  const question = resumeQuestionText(minutes, tokens)
  return {
    id: question,
    header: RESUME_HEADER,
    question,
    options: [
      { label: RESUME_COMPACT_ANSWER, description: "Resume with a summary and use fewer tokens." },
      { label: RESUME_KEEP_ANSWER, description: "Resume without changing the conversation." },
      {
        label: RESUME_NEVER_ANSWER,
        description: "Keep full history and skip future resume prompts.",
      },
    ],
    multiSelect: false,
  }
}

const CONTINUE: UserDialogResult = { behavior: "completed", result: "continue" }
const COMPACT: UserDialogResult = { behavior: "completed", result: "compact" }
const CANCELLED: UserDialogResult = { behavior: "cancelled" }

export class ClaudeResumeDialog {
  readonly #context: ClaudeResumeDialogContext

  constructor(context: ClaudeResumeDialogContext) {
    this.#context = context
  }

  readonly onUserDialog: OnUserDialog = async (request, options) => {
    if (request.dialogKind !== RESUME_DIALOG_KIND) return CANCELLED
    if (this.#context.idleCompaction() === "off") return CONTINUE
    const question = resumeQuestion(
      count(request.payload.sessionAgeMinutes),
      count(request.payload.estimatedTokens),
    )
    const answers = await askQuestions(this.#context, options.requestId, [question], options.signal)
    if (answers === null) return CANCELLED
    const raw = answers[question.id]
    const answer = typeof raw === "string" ? raw : raw?.[0]
    if (answer === RESUME_COMPACT_ANSWER) return COMPACT
    if (answer === RESUME_NEVER_ANSWER) this.#context.disableIdleCompaction()
    return CONTINUE
  }
}
