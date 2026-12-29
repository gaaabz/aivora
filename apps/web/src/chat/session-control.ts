import type {
  ApprovalDecision,
  PromptAttachment,
  PromptReference,
  UserInputAnswers,
} from "@aivora/contracts"

import { type ComposerFile, toPromptAttachments } from "./attachments"
import type { DispatchMode } from "./dispatch-mode"
import { type PromptOptions, type PromptTurn, promptOptionsOf } from "./send"
import type { RequestResponse, RespondError, RespondToRequest } from "./use-request-responder"
import type { ControlError, ControlResult, SessionControl } from "./use-turn-controls"

interface OfThread {
  readonly threadId?: string
}

type QueueAction =
  | { readonly action: "promote" | "cancel"; readonly runId: string }
  | {
      readonly action: "edit"
      readonly runId: string
      readonly text: string
      readonly references?: readonly PromptReference[]
    }
  | { readonly action: "resume" }

type QueueCommand = QueueAction & OfThread

type RequestAnswer =
  | { readonly requestId: string; readonly decision: ApprovalDecision }
  | { readonly requestId: string; readonly answers: UserInputAnswers }

type RespondAnswer = RequestAnswer & OfThread

export interface ControlBridge {
  prompt(
    text: string,
    attachments?: readonly PromptAttachment[],
    options?: PromptOptions,
  ): Promise<unknown>
  interrupt(threadId?: string): Promise<unknown>
  forceStop(threadId?: string): Promise<unknown>
  queue(command: QueueCommand): Promise<unknown>
  respond(answer: RespondAnswer): Promise<unknown>
}

const METHODS = ["prompt", "interrupt", "forceStop", "queue", "respond"] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function readControlBridge(candidate: unknown): ControlBridge | undefined {
  if (!isRecord(candidate)) return undefined
  const { session } = candidate
  if (!isRecord(session)) return undefined
  if (METHODS.some((method) => typeof session[method] !== "function")) return undefined
  const call =
    (method: (typeof METHODS)[number]) =>
    (...args: unknown[]): Promise<unknown> =>
      (session[method] as (...forwarded: unknown[]) => Promise<unknown>).apply(session, args)
  return {
    prompt: (text, attachments, options) =>
      options !== undefined
        ? call("prompt")(text, attachments, options)
        : attachments === undefined
          ? call("prompt")(text)
          : call("prompt")(text, attachments),
    interrupt: call("interrupt"),
    forceStop: call("forceStop"),
    queue: call("queue"),
    respond: call("respond"),
  }
}

interface Refusal {
  readonly code: string
  readonly message: string | undefined
}

type Answer = { readonly ok: true } | { readonly ok: false; readonly refusal: Refusal | undefined }

function answerOf(raw: unknown): Answer | undefined {
  if (!isRecord(raw)) return undefined
  if (raw.ok === true) return { ok: true }
  if (raw.ok !== false) return undefined
  const { refusal } = raw
  if (!isRecord(refusal) || typeof refusal.code !== "string")
    return { ok: false, refusal: undefined }
  return {
    ok: false,
    refusal: {
      code: refusal.code,
      message: typeof refusal.message === "string" ? refusal.message : undefined,
    },
  }
}

const CONTROL_ERRORS: Readonly<Record<string, ControlError>> = {
  nothing_to_stop: "nothing_to_stop",
  steer_unsupported: "steer_unsupported",
  run_not_queued: "run_not_queued",
  run_not_found: "run_not_queued",
  no_session_running: "unavailable",
  backend_unreachable: "unavailable",
}

function failed(message?: string): ControlResult {
  return message === undefined
    ? { ok: false, error: "failed" }
    : { ok: false, error: "failed", message }
}

function controlResult(raw: unknown): ControlResult {
  const answer = answerOf(raw)
  if (answer === undefined) return failed()
  if (answer.ok) return { ok: true }
  const error = CONTROL_ERRORS[answer.refusal?.code ?? ""] ?? "failed"
  const message = answer.refusal?.message
  return message === undefined ? { ok: false, error } : { ok: false, error, message }
}

async function attempt(request: () => Promise<unknown>): Promise<ControlResult> {
  try {
    return controlResult(await request())
  } catch (error) {
    return failed(messageOf(error))
  }
}

const UNAVAILABLE: ControlResult = { ok: false, error: "unavailable" }

export function createSessionControl(
  bridge: ControlBridge | undefined,
  currentTurn: () => PromptTurn | undefined,
  threadId?: string,
): SessionControl {
  if (bridge === undefined) {
    const unavailable = async (): Promise<ControlResult> => UNAVAILABLE
    return {
      prompt: unavailable,
      interrupt: unavailable,
      forceStop: unavailable,
      promote: unavailable,
      edit: unavailable,
      cancel: unavailable,
      resume: unavailable,
    }
  }
  const thread: OfThread = threadId === undefined ? {} : { threadId }
  const target: readonly string[] = threadId === undefined ? [] : [threadId]
  const queue = (command: QueueAction): Promise<ControlResult> =>
    attempt(() => bridge.queue({ ...command, ...thread }))
  return {
    prompt: (text: string, dispatch: DispatchMode, files: readonly ComposerFile[] = []) =>
      attempt(async () => {
        const attachments = files.length === 0 ? undefined : toPromptAttachments(files)
        const turn = currentTurn()
        if (turn === undefined) {
          return threadId === undefined
            ? bridge.prompt(text, attachments)
            : bridge.prompt(text, attachments, thread)
        }
        return bridge.prompt(text, attachments, {
          ...promptOptionsOf(turn, dispatch === "send" ? undefined : dispatch),
          ...thread,
        })
      }),
    interrupt: () => attempt(() => bridge.interrupt(...target)),
    forceStop: () => attempt(() => bridge.forceStop(...target)),
    promote: (runId) => queue({ action: "promote", runId }),
    edit: (runId, text, references = []) =>
      queue({
        action: "edit",
        runId,
        text,
        ...(references.length === 0 ? {} : { references }),
      }),
    cancel: (runId) => queue({ action: "cancel", runId }),
    resume: () => queue({ action: "resume" }),
  }
}

function respondAnswerOf(requestId: string, response: RequestResponse): RequestAnswer {
  switch (response.kind) {
    case "decision":
      return { requestId, decision: response.decision }
    case "answers":
      return { requestId, answers: response.answers }
    case "cancel":
      return { requestId, decision: "cancel" }
  }
}

function respondError(code: string | undefined): RespondError {
  return code === "request_not_live" || code === "already_resolved" ? code : "failed"
}

export function createRespondToRequest(
  bridge: ControlBridge | undefined,
  threadId?: string,
): RespondToRequest {
  return async (requestId, response) => {
    if (bridge === undefined) return { ok: false, error: "failed" }
    let answer: Answer | undefined
    try {
      answer = answerOf(
        await bridge.respond({
          ...respondAnswerOf(requestId, response),
          ...(threadId === undefined ? {} : { threadId }),
        }),
      )
    } catch {
      return { ok: false, error: "failed" }
    }
    if (answer === undefined) return { ok: false, error: "failed" }
    if (answer.ok) return { ok: true }
    return { ok: false, error: respondError(answer.refusal?.code) }
  }
}
