import {
  ASK_PERSON_TOOL,
  isAccentColor,
  LIST_IMPORTS_TOOL,
  LIST_WEB_IMAGES_TOOL,
  SAVE_WEB_IMAGE_TOOL,
  type UserInputAnswers,
  type UserQuestion,
  type UserQuestionOption,
} from "@aivora/contracts"
import type { ImageStudio } from "../images/image-studio.ts"
import { type AgentToolDefinition, AgentToolError, type Fields, isFields } from "./agent-tool.ts"

const LIMITS = { header: 40, question: 400, label: 120, description: 240 } as const
const MAX_QUESTIONS = 4
const MIN_OPTIONS = 2
const MAX_OPTIONS = 4

export const ASK_INSTRUCTIONS = [
  `Questions for the person: before you create content, check that you know what it is about, such as the product, the offer, the news or the goal. If neither the person nor the client data says it, do not invent it or write something generic: first ask with ${ASK_PERSON_TOOL}, before any other work. Do the same with any other gap that would really change the result. The tool shows options to pick and waits for the answer.`,
  "Everything else has a sensible default, such as the network, format, size, tone or hashtags: choose it yourself and say in one line what you assumed. When the request already says what the content is about, do the work without asking.",
  `Ask everything in one call, ${MAX_QUESTIONS} questions at most, and never ask what the person or the client data already told you. Never end a message with a list of questions or options. Only if you do not have that tool, ask briefly in your message.`,
  "Approval: the person approves the pieces in Aivora, and never the same thing twice. By default deliver each piece complete: save it and make its picture or video in the same turn. Showing the copy first is fine if the person asks for it or if the picture depends on it. A copy they already accepted is final: use it word for word, save it with textApproved and do not ask about it again. Never ask again for a part that is already approved; when only one part changes, only that part is reviewed. If they explicitly ask only for the text, give them only the text.",
  `When work for a client needs a photo or a logo that is not in ${LIST_IMPORTS_TOOL}, find it yourself before you ask for a file: look first on the client's own website and profiles, see the pictures of a page with ${LIST_WEB_IMAGES_TOOL} and save the right one with ${SAVE_WEB_IMAGE_TOOL}. Ask the person for a file only if you do not find it. In your answer say which page each saved picture came from, and if it is not a site of the client, that they must confirm the permission to use it before publishing.`,
].join("\n")

export type AskPerson = (
  questions: readonly UserQuestion[],
  signal: AbortSignal,
) => Promise<UserInputAnswers | null>

export interface AskScope {
  readonly clientId: string | undefined
  readonly images: Pick<ImageStudio, "find">
  readonly ask: AskPerson
  readonly signal: AbortSignal
}

function textOf(value: unknown, limit: number, field: string): string {
  const text = typeof value === "string" ? value.trim() : ""
  if (text === "" || text.length > limit) {
    throw new AgentToolError(
      "malformed_request",
      `Escribe un texto de ${limit} caracteres o menos.`,
      field,
    )
  }
  return text
}

function listOf(value: unknown, min: number, max: number, field: string): readonly Fields[] {
  if (!Array.isArray(value) || value.length < min || value.length > max || !value.every(isFields)) {
    throw new AgentToolError("malformed_request", `Envía entre ${min} y ${max}.`, field)
  }
  return value
}

function optionOf(input: Fields, scope: AskScope, field: string): UserQuestionOption {
  const { clientId, images } = scope
  const image = clientId === undefined ? undefined : images.find(clientId, input.imageId)
  return {
    label: textOf(input.label, LIMITS.label, `${field}.label`),
    description:
      input.description === undefined
        ? ""
        : textOf(input.description, LIMITS.description, `${field}.description`),
    ...(clientId === undefined || image === undefined
      ? {}
      : { image: { clientId, id: image.id, mime: image.mime } }),
    ...(isAccentColor(input.color) ? { color: input.color } : {}),
  }
}

function questionOf(input: Fields, index: number, scope: AskScope): UserQuestion {
  const field = `questions[${index}]`
  const options = listOf(input.options, MIN_OPTIONS, MAX_OPTIONS, `${field}.options`).map(
    (option, position) => optionOf(option, scope, `${field}.options[${position}]`),
  )
  if (new Set(options.map(({ label }) => label)).size < options.length) {
    throw new AgentToolError(
      "malformed_request",
      "Dos opciones tienen el mismo texto.",
      `${field}.options`,
    )
  }
  return {
    id: `q${index + 1}`,
    header: textOf(input.header, LIMITS.header, `${field}.header`),
    question: textOf(input.question, LIMITS.question, `${field}.question`),
    options,
    multiSelect: input.multiSelect === true,
    required: true,
  }
}

export const ASK_TOOL: AgentToolDefinition & {
  run(input: Fields, scope: AskScope): Promise<unknown>
} = {
  name: ASK_PERSON_TOOL,
  description: [
    `Ask the person up to ${MAX_QUESTIONS} questions as options to pick, and wait for the answer. It works with or without a client, and the wait has no time limit.`,
    "Use it only for what changes the result and you cannot decide yourself. Send every question in one call.",
    "Write in the person's language. Give 2 to 4 short, clear and different options, with the one you recommend first. The person can always write another answer, so never add an option such as Other or Another topic, or one that only says they will write it.",
    "Set multiSelect when several options can be true at once.",
    `To let the person choose between images, put in imageId the id of an image of this client, from read_lotes, list_designs or ${LIST_IMPORTS_TOOL}. To show a colour, send color as #RRGGBB. An unknown image or colour is left out and the option shows only its text.`,
    "The answers are the person's own words. If dismissed is true, go on with your best choice, say which one, and do not ask again.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: MAX_QUESTIONS,
        items: {
          type: "object",
          properties: {
            header: { type: "string", description: "One to three words, such as Tono." },
            question: { type: "string", description: "One full, simple question." },
            multiSelect: { type: "boolean" },
            options: {
              type: "array",
              minItems: MIN_OPTIONS,
              maxItems: MAX_OPTIONS,
              items: {
                type: "object",
                properties: {
                  label: { type: "string", description: "One to six words." },
                  description: { type: "string", description: "One short sentence." },
                  imageId: { type: "string" },
                  color: { type: "string", description: "#RRGGBB" },
                },
                required: ["label"],
                additionalProperties: false,
              },
            },
          },
          required: ["header", "question", "options"],
          additionalProperties: false,
        },
      },
    },
    required: ["questions"],
    additionalProperties: false,
  },
  async run(input, scope) {
    const questions = listOf(input.questions, 1, MAX_QUESTIONS, "questions").map((entry, index) =>
      questionOf(entry, index, scope),
    )
    const answers = await scope.ask(questions, scope.signal)
    scope.signal.throwIfAborted()
    if (answers === null) return { dismissed: true }
    return {
      answers: questions.map(({ id, question }) => ({ question, answer: answers[id] ?? null })),
    }
  },
}
