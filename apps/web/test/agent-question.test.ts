import type { UserQuestion } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { AgentQuestionView, AttachedQuestion } from "../src/chat/agent-question"
import { type AskState, initialAsk, pickOption, primaryAction } from "../src/chat/ask-state"
import { ComposerView } from "../src/chat/composer"
import { IDLE } from "../src/chat/composer-submit"
import { EMPTY_PROVIDER_STATE } from "../src/chat/provider-state"
import { QuestionSummary } from "../src/chat/question-summary"
import { type AgentAsk, pendingQuestion } from "../src/chat/use-agent-ask"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ASK_REQUEST, ASKQ } from "./ask-fixture"

const first = initialAsk(ASKQ)

function askOf(state: AskState, extra: Partial<AgentAsk> = {}): AgentAsk {
  return {
    requestId: "ask-request",
    questions: ASKQ,
    state,
    text: "",
    answerable: false,
    customAllowed: true,
    isResponding: false,
    error: null,
    onPick: vi.fn(),
    onOther: vi.fn(),
    onBack: vi.fn(),
    onPrimary: vi.fn(),
    onDismiss: vi.fn(),
    ...extra,
  }
}

function panel(state: AskState, extra: Partial<AgentAsk> = {}, focusedOption?: number): string {
  return renderToStaticMarkup(
    createElement(AgentQuestionView, {
      ask: askOf(state, extra),
      ...(focusedOption === undefined ? {} : { focusedOption }),
    }),
  )
}

function composer(ask: AgentAsk | null): string {
  return renderToStaticMarkup(
    createElement(
      ConversationProvider,
      null,
      createElement(ComposerView, {
        draft: "borrador del chat",
        client: null,
        clients: [],
        status: IDLE,
        onDraft: () => undefined,
        onSubmit: async () => true,
        onPickClient: () => undefined,
        ask,
      }),
    ),
  )
}

function secondStep(): AskState {
  return primaryAction(ASKQ, pickOption(ASKQ, first, 0)).state
}

describe("the question panel", () => {
  it("shows the title, the progress, the question and its numbered options", () => {
    const html = panel(first)
    for (const text of [
      "Tono",
      "1 de 2",
      ASKQ[0]?.question ?? "",
      "Cálido y familiar",
      ">3</span>",
    ])
      expect(html).toContain(text)
    expect(html).toContain('aria-label="Descartar la pregunta sin responder"')
    expect(html).not.toContain("Pregunta anterior")
    expect(html.match(/data-slot="toggle-group-item"/g)).toHaveLength(3)
    expect(html).not.toContain("<input")
  })

  it("marks the chosen option, also when the person comes back", () => {
    const there = primaryAction(ASKQ, pickOption(ASKQ, first, 2)).state
    expect(panel({ ...there, step: 0 })).toMatch(
      /aria-checked="true"[^>]*>[\s\S]*Elegante y sobrio/,
    )
  })

  it("uses checkboxes for several answers and offers the previous question", () => {
    const html = panel(secondStep())
    expect(html).toContain("Puedes elegir varias.")
    expect(html).toContain("Pregunta anterior")
    expect(html.match(/data-slot="checkbox"/g)).toHaveLength(3)
  })

  it("shows a colour, and the preview of the focused option", () => {
    const question: UserQuestion = {
      ...(ASKQ[0] as UserQuestion),
      options: [
        { label: "Uno", description: "", color: "#F2703A", preview: "Vista previa" },
        { label: "Dos", description: "" },
      ],
    }
    const extra = { questions: [question] }
    expect(panel(initialAsk([question]), extra)).toContain("background:#F2703A")
    expect(panel(initialAsk([question]), extra)).not.toContain("Vista previa")
    expect(panel(initialAsk([question]), extra, 0)).toContain("Vista previa")
  })

  it("draws nothing without a question", () => {
    expect(renderToStaticMarkup(createElement(AttachedQuestion, { ask: null }))).toBe("")
  })
})

describe("the composer while a question is open", () => {
  it("is the only field for another answer and keeps the draft of the chat out", () => {
    const html = composer(askOf(first, { text: "Más juvenil", answerable: true }))
    expect(html.match(/<textarea/g)).toHaveLength(1)
    expect(html).toContain("Escribe otra respuesta…")
    expect(html).toContain("Más juvenil")
    expect(html).not.toContain("borrador del chat")
    expect(html).toMatch(/>Siguiente</)
    expect(composer(null)).toContain("borrador del chat")
  })

  it("does not send until there is an answer", () => {
    expect(composer(askOf(first))).toMatch(/<button[^>]*disabled=""[^>]*>Siguiente/)
    expect(composer(askOf(first, { answerable: true }))).not.toMatch(
      /<button[^>]*disabled=""[^>]*>Siguiente/,
    )
  })
})

describe("the pending question of a conversation", () => {
  it("is the first one still waiting", () => {
    const of = (...items: (typeof ASK_REQUEST)[]) =>
      pendingQuestion({ ...EMPTY_PROVIDER_STATE, items })
    const waiting = { ...ASK_REQUEST, status: "waiting" as const }
    expect(of(waiting)).toBe(waiting)
    expect(of({ ...waiting, status: "cancelled" })).toBeUndefined()
    expect(of({ ...waiting, answers: { tono: "Festivo" } })).toBeUndefined()
  })
})

describe("QuestionSummary", () => {
  const resume: UserQuestion = {
    id: "resume",
    header: "Reanudar",
    question: "This session is 3h 20m old and uses 150,000 tokens. Compact it before continuing?",
    options: [
      { label: "Compact and continue", description: "" },
      { label: "Don't ask again", description: "" },
    ],
  }

  it("says Compactada tras the age when the answer is to compact", () => {
    const html = renderToStaticMarkup(
      createElement(QuestionSummary, {
        questions: [resume],
        answers: { resume: "Compact and continue" },
      }),
    )
    expect(html).toContain("Compactada tras 3h 20m")
  })

  it("lists the answer when the person chose not to compact", () => {
    const html = renderToStaticMarkup(
      createElement(QuestionSummary, {
        questions: [resume],
        answers: { resume: "Don't ask again" },
      }),
    )
    expect(html).not.toContain("Compactada")
    expect(html).toContain("Don&#x27;t ask again")
  })
})
