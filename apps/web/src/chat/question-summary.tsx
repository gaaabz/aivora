import type { UserInputAnswers, UserQuestion } from "@aivora/contracts"
import type { JSX } from "react"
import { StoredImage } from "@/media/piece-image"
import { claudeResumeCompactionAge } from "@/vendor/t3code/claudeCompaction"

import { answerText, chosenOptions } from "./ask-state"

export const SUMMARY_TITLE = "Respondiste:"

export function compactionSummary(
  questions: readonly UserQuestion[],
  answers: UserInputAnswers,
): string | null {
  const age = claudeResumeCompactionAge({
    questionTextById: Object.fromEntries(
      questions.map((question) => [question.id, question.question]),
    ),
    answers,
  })
  return age === null ? null : `Compactada tras ${age}`
}

export interface QuestionSummaryProps {
  readonly questions: readonly UserQuestion[]
  readonly answers: UserInputAnswers
}

export function QuestionSummary({ questions, answers }: QuestionSummaryProps): JSX.Element {
  const compacted = compactionSummary(questions, answers)
  return (
    <div data-slot-name="question-summary" className="flex flex-col gap-1 text-sm text-(--ink-250)">
      <span className="font-medium text-(--ink-200)">{SUMMARY_TITLE}</span>
      {compacted !== null ? (
        <span>{compacted}</span>
      ) : (
        <dl className="m-0 flex flex-col gap-1">
          {questions.map((question) => {
            const answer = answers[question.id]
            if (answer === undefined) return null
            return (
              <div key={question.id} className="flex flex-col wrap-anywhere">
                <dt>{question.question}</dt>
                <dd className="m-0 text-foreground">{answerText(answer)}</dd>
                {chosenOptions(question, answer).map(({ label, image, color }) =>
                  image !== undefined ? (
                    <dd key={label} className="m-0 pt-1">
                      <StoredImage target={image} className="h-16 w-24 rounded-sm" />
                    </dd>
                  ) : color !== undefined ? (
                    <dd key={label} className="m-0 pt-1">
                      <span
                        aria-hidden="true"
                        className="block size-6 rounded-sm border border-line-strong"
                        style={{ background: color }}
                      />
                    </dd>
                  ) : null,
                )}
              </div>
            )
          })}
        </dl>
      )}
    </div>
  )
}
