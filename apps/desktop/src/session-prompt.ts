import { request as httpRequest } from "node:http"
import type {
  AcpStopReason,
  ApprovalDecision,
  InteractionMode,
  ModelSelection,
  PromptAttachment,
  RunStatus,
  RuntimeMode,
  SessionRefusalCode,
  SessionUsage,
  UserInputAnswers,
} from "@aivora/contracts"
import { isClientId, isProviderInstanceId, isSessionThreadId } from "@aivora/contracts"
import { validatePromptAttachments } from "./prompt-attachments.ts"

/**
 * The prompt, from main's side: one text out, one turn's outcome back.
 *
 * The renderer owns no socket, so pressing send is not a request the window makes; it is one it
 * asks main for. This file is main's whole part of it — one fixed path, this launch's bearer, the
 * renderer's Origin (so the backend's allowlist answers exactly as it does for every other route),
 * and the text verbatim. The renderer names no route, no session and no channel.
 *
 * ## Mirrored, not shared
 *
 * `/session/prompt` and the two bodies below live here because `apps/desktop` reaches the backend
 * over the wire, not through its modules: this is the same discipline `session-follow.ts` keeps for
 * the event stream. When the wire shapes are unified in `packages/contracts`, this module's local
 * copies are what goes away.
 *
 * ## Every way it can fail is a code
 *
 *  - `malformed_request` — the caller handed over something that is not a non-blank text, so
 *    nothing was sent at all,
 *  - `no_session_running` — the backend has not started, or started no agent,
 *  - `backend_unreachable` — the request could not be made,
 *  - `prompt_failed` — the answer was not readable, or none came within the bound,
 *  - and every code the session itself refused with, handed back unchanged.
 *
 * The bound is a ceiling, never pacing: a turn ends on its own events, so a long legitimate turn is
 * not cut by a clock — but a wedged channel cannot hang the window forever either.
 */

/** The backend route this posts to; the same path `apps/backend/src/session-prompt.ts` serves. */
export const SESSION_PROMPT_PATH = "/session/prompt"

/** The default ceiling on one prompt's answer. Ten minutes: a bound, not a pace. */
export const SESSION_PROMPT_TIMEOUT_MS = 10 * 60 * 1000

/**
 * Why a prompt did not do what it asked: the session's own refusal codes, plus the four facts only
 * this process knows.
 */
export type SessionPromptRefusalCode =
  | SessionRefusalCode
  | "no_session_running"
  | "malformed_request"
  | "backend_unreachable"
  | "prompt_failed"
  | "run_not_found"
  | "nothing_to_stop"
  | "steer_unsupported"
  | "run_not_queued"
  | "already_resolved"
  | "request_not_live"
  | "invalid_response"

export interface SessionPromptRefusal {
  readonly code: SessionPromptRefusalCode
  readonly message: string
}

/** What one prompt answered: how the turn ended and what it spent, or why it did not run. */
export type SessionPromptOutcome =
  | {
      readonly ok: true
      readonly stopReason: AcpStopReason | "accepted" | "queued" | "steered"
      readonly usage: SessionUsage
      readonly runId?: string
      readonly status?: RunStatus
    }
  | { readonly ok: false; readonly refusal: SessionPromptRefusal }

export type SessionCommandOutcome =
  | { readonly ok: true; readonly runId?: string }
  | { readonly ok: false; readonly refusal: SessionPromptRefusal }

export interface PromptOptions {
  readonly selection?: ModelSelection
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
  readonly dispatch?: "queue" | "steer"
  readonly threadId?: string
  readonly clientId?: string
}

interface OfThread {
  readonly threadId?: string
}

export type QueueCommand = OfThread &
  (
    | { readonly action: "promote" | "cancel"; readonly runId: string }
    | { readonly action: "edit"; readonly runId: string; readonly text: string }
    | { readonly action: "resume" }
  )

export type RespondAnswer = OfThread &
  (
    | {
        readonly requestId: string
        readonly decision: ApprovalDecision
        readonly feedback?: string
      }
    | { readonly requestId: string; readonly answers: UserInputAnswers }
  )

/** The window's requests of the session. One method each, no channel, no socket (see `./bridge.ts`). */
export interface SessionPromptBridge {
  prompt(
    text: string,
    attachments?: readonly PromptAttachment[],
    options?: PromptOptions,
  ): Promise<SessionPromptOutcome>
  interrupt(threadId?: string): Promise<SessionCommandOutcome>
  forceStop(threadId?: string): Promise<SessionCommandOutcome>
  queue(command: QueueCommand): Promise<SessionCommandOutcome>
  respond(answer: RespondAnswer): Promise<SessionCommandOutcome>
  archive(threadId: string, archived: boolean): Promise<SessionCommandOutcome>
  remove(threadId: string): Promise<SessionCommandOutcome>
  reveal(): Promise<void>
}

export interface SessionPrompterOptions {
  /** This launch's loopback base URL, or `undefined` before the backend has started. */
  readonly baseUrl: () => string | undefined
  /** This launch's bearer, sent as `Authorization`. Never logged. */
  readonly token: () => string
  /** The renderer's Origin, so the backend's allowlist answers as it does for the renderer. */
  readonly origin: () => string
  /** How long one prompt may go unanswered before it is refused. */
  readonly timeoutMs?: number
  /** Where a failed prompt is reported. Defaults to silence: the caller also gets the refusal. */
  readonly onLog?: (line: string) => void
}

export interface SessionPrompter {
  /**
   * Sends one text and answers the turn's outcome. Takes `unknown` because its argument arrives
   * over IPC: a caller that sends anything else is refused here, before a request is made.
   */
  prompt(text: unknown, attachments?: unknown, options?: unknown): Promise<SessionPromptOutcome>
  interrupt(threadId?: unknown): Promise<SessionCommandOutcome>
  forceStop(threadId?: unknown): Promise<SessionCommandOutcome>
  queue(command: unknown): Promise<SessionCommandOutcome>
  respond(answer: unknown): Promise<SessionCommandOutcome>
  archive(threadId: unknown, archived: unknown): Promise<SessionCommandOutcome>
  remove(threadId: unknown): Promise<SessionCommandOutcome>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type Refused = { readonly ok: false; readonly refusal: SessionPromptRefusal }

function refusalOf(parsed: Record<string, unknown>): Refused | undefined {
  const refusal = parsed.refusal
  if (!isRecord(refusal)) return undefined
  const { code, message } = refusal
  if (typeof code !== "string" || typeof message !== "string") return undefined
  return { ok: false, refusal: { code: code as SessionPromptRefusalCode, message } }
}

function recordOf(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** A readable `TurnResult`: the session's own words, or `undefined` when the body is not one. */
function outcomeOf(body: string): SessionPromptOutcome | undefined {
  const parsed = recordOf(body)
  if (parsed === undefined) return undefined

  if (parsed.ok === true) {
    const { stopReason, usage, runId, status } = parsed
    if (typeof stopReason !== "string") return undefined
    if (!isRecord(usage)) return undefined
    const { tokens, costUsd } = usage
    if (typeof tokens !== "number" || typeof costUsd !== "number") return undefined
    return {
      ok: true,
      stopReason: stopReason as AcpStopReason,
      usage: { tokens, costUsd },
      ...(typeof runId === "string" ? { runId } : {}),
      ...(typeof status === "string" ? { status: status as RunStatus } : {}),
    }
  }

  return parsed.ok === false ? refusalOf(parsed) : undefined
}

function commandOutcomeOf(body: string): SessionCommandOutcome | undefined {
  const parsed = recordOf(body)
  if (parsed === undefined) return undefined
  if (parsed.ok === true) {
    return typeof parsed.runId === "string" ? { ok: true, runId: parsed.runId } : { ok: true }
  }
  return parsed.ok === false ? refusalOf(parsed) : undefined
}

type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; message: string }

const PROVIDERS = ["claude", "codex", "acp"]
const RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"]
const INTERACTION_MODES = ["default", "plan"]
const DISPATCHES = ["queue", "steer"]
const DECISIONS = ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"]

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key))
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isOneOf(value: unknown, allowed: readonly string[]): boolean {
  return typeof value === "string" && allowed.includes(value)
}

function isThread(value: unknown): value is string | undefined {
  return value === undefined || isSessionThreadId(value)
}

function isSelection(value: unknown): value is ModelSelection {
  if (!isRecord(value) || !onlyKeys(value, ["provider", "instanceId", "model", "options"]))
    return false
  if (!isOneOf(value.provider, PROVIDERS) || !isText(value.model)) return false
  if (value.instanceId !== undefined && !isProviderInstanceId(value.instanceId)) return false
  return (
    Array.isArray(value.options) &&
    value.options.every(
      (option: unknown) =>
        isRecord(option) &&
        onlyKeys(option, ["id", "value"]) &&
        typeof option.id === "string" &&
        (typeof option.value === "string" || typeof option.value === "boolean"),
    )
  )
}

function checkPromptOptions(options: unknown): Checked<PromptOptions> {
  if (options === undefined) return { ok: true, value: {} }
  const bad = (message: string): Checked<PromptOptions> => ({ ok: false, message })
  if (!isRecord(options)) return bad("options must be an object")
  const known = ["selection", "runtimeMode", "interactionMode", "dispatch", "threadId", "clientId"]
  if (!onlyKeys(options, known)) {
    return bad("options carry a field this app does not forward")
  }
  const { selection, runtimeMode, interactionMode, dispatch } = options
  if (selection !== undefined && !isSelection(selection)) return bad("selection is not valid")
  if (runtimeMode !== undefined && !isOneOf(runtimeMode, RUNTIME_MODES)) {
    return bad("runtimeMode is not valid")
  }
  if (interactionMode !== undefined && !isOneOf(interactionMode, INTERACTION_MODES)) {
    return bad("interactionMode is not valid")
  }
  if (dispatch !== undefined && !isOneOf(dispatch, DISPATCHES)) return bad("dispatch is not valid")
  if (!isThread(options.threadId)) return bad("threadId is not valid")
  if (options.clientId !== undefined && !isClientId(options.clientId)) {
    return bad("clientId is not valid")
  }
  return { ok: true, value: options as PromptOptions }
}

function checkQueueCommand(input: unknown): Checked<{ path: string; body: object }> {
  const bad = (message: string): Checked<{ path: string; body: object }> => ({
    ok: false,
    message,
  })
  if (!isRecord(input)) return bad("the queue command must be an object")
  const { threadId, ...command } = input
  if (!isThread(threadId)) return bad("threadId is not valid")
  const thread = threadId === undefined ? {} : { threadId }
  const { action, runId, text } = command
  if (action === "resume") {
    if (!onlyKeys(command, ["action"])) return bad("resume takes no other field")
    return { ok: true, value: { path: "/session/queue/resume", body: thread } }
  }
  if (action === "promote" || action === "cancel") {
    if (!onlyKeys(command, ["action", "runId"]) || !isText(runId)) {
      return bad(`${action} takes exactly a runId`)
    }
    return { ok: true, value: { path: `/session/queue/${action}`, body: { runId, ...thread } } }
  }
  if (action === "edit") {
    if (!onlyKeys(command, ["action", "runId", "text"]) || !isText(runId)) {
      return bad("edit takes exactly a runId and a text")
    }
    if (typeof text !== "string") return bad("edit takes exactly a runId and a text")
    return { ok: true, value: { path: "/session/queue/edit", body: { runId, text, ...thread } } }
  }
  return bad("the queue action is not valid")
}

function checkRespondAnswer(input: unknown): Checked<RespondAnswer> {
  const bad = (message: string): Checked<RespondAnswer> => ({ ok: false, message })
  if (!isRecord(input) || !isText(input.requestId)) return bad("a response needs a requestId")
  const { threadId, ...answer } = input
  if (!isThread(threadId)) return bad("threadId is not valid")
  const { decision, answers, feedback } = answer
  if (decision !== undefined) {
    if (answers !== undefined || !onlyKeys(answer, ["requestId", "decision", "feedback"])) {
      return bad("a response carries a decision or answers, not both")
    }
    if (!isOneOf(decision, DECISIONS)) return bad("the decision is not valid")
    if (feedback !== undefined && typeof feedback !== "string") return bad("feedback is not text")
    return { ok: true, value: input as unknown as RespondAnswer }
  }
  if (!onlyKeys(answer, ["requestId", "answers"]) || !isRecord(answers)) {
    return bad("a response carries a decision or answers")
  }
  const valid = Object.values(answers).every(
    (value) =>
      typeof value === "string" ||
      (Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string")),
  )
  return valid
    ? { ok: true, value: input as unknown as RespondAnswer }
    : bad("the answers are not valid")
}

export function createSessionPrompter(options: SessionPrompterOptions): SessionPrompter {
  const log = options.onLog ?? (() => {})
  const timeoutMs = options.timeoutMs ?? SESSION_PROMPT_TIMEOUT_MS

  function refuse(code: SessionPromptRefusalCode, message: string): Refused {
    log(`session prompt refused (${code}): ${message}`)
    return { ok: false, refusal: { code, message } }
  }

  function post<T>(
    path: string,
    body: object,
    read: (body: string) => T | undefined,
  ): Promise<T | Refused> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) {
      return Promise.resolve(
        refuse(
          "no_session_running",
          "no session is running: the backend has not started, so there is nothing to prompt",
        ),
      )
    }

    return new Promise<T | Refused>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (outcome: T | Refused): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(outcome)
      }

      const payload = JSON.stringify(body)
      const request = httpRequest(
        new URL(path, baseUrl),
        {
          method: "POST",
          agent: false,
          headers: {
            authorization: `Bearer ${options.token()}`,
            origin: options.origin(),
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
            accept: "application/json",
          },
        },
        (response) => {
          let received = ""
          response.setEncoding("utf8")
          response.on("data", (chunk: string) => {
            received += chunk
          })
          response.on("end", () => {
            const status = response.statusCode ?? 0
            const outcome = read(received)
            if (outcome === undefined) {
              settle(
                refuse(
                  "prompt_failed",
                  `the session prompt answered ${String(status)} with a body this app cannot read`,
                ),
              )
              return
            }
            settle(outcome)
          })
          response.on("error", () => {
            settle(refuse("prompt_failed", "the session prompt failed while it was being read"))
          })
        },
      )

      timer = setTimeout(() => {
        request.destroy()
        settle(
          refuse(
            "prompt_failed",
            `the session prompt did not answer within ${String(timeoutMs)}ms`,
          ),
        )
      }, timeoutMs)
      timer.unref()

      request.on("error", (error: unknown) => {
        settle(
          refuse(
            "backend_unreachable",
            `the session prompt could not be sent: ${messageOf(error)}`,
          ),
        )
      })
      request.end(payload)
    })
  }

  function command(path: string, body: object): Promise<SessionCommandOutcome> {
    return post(path, body, commandOutcomeOf)
  }

  function threadCommand(path: string, threadId: unknown): Promise<SessionCommandOutcome> {
    if (!isThread(threadId)) return malformed("thread", "threadId is not valid")
    return command(path, threadId === undefined ? {} : { threadId })
  }

  function malformed(what: string, message: string): Promise<SessionCommandOutcome> {
    return Promise.resolve(
      refuse("malformed_request", `${what} rejected: ${message}; nothing was sent`),
    )
  }

  return {
    async prompt(
      text: unknown,
      attachments?: unknown,
      promptOptions?: unknown,
    ): Promise<SessionPromptOutcome> {
      if (typeof text !== "string") {
        return refuse("malformed_request", "prompt text must be a string; nothing was sent")
      }
      if (text.trim().length === 0) {
        return refuse("malformed_request", "prompt text must not be blank; nothing was sent")
      }

      const checked = validatePromptAttachments(attachments)
      if (!checked.ok) {
        return refuse(
          "malformed_request",
          `prompt attachments rejected: ${checked.message}; nothing was sent`,
        )
      }

      const extras = checkPromptOptions(promptOptions)
      if (!extras.ok) {
        return refuse(
          "malformed_request",
          `prompt options rejected: ${extras.message}; nothing was sent`,
        )
      }

      const outcome = await post(
        SESSION_PROMPT_PATH,
        {
          text,
          ...(checked.attachments.length === 0 ? {} : { attachments: checked.attachments }),
          ...extras.value,
        },
        outcomeOf,
      )
      if (outcome.ok) log(`session prompt answered: the turn ended ${outcome.stopReason}`)
      return outcome
    },

    interrupt: (threadId) => threadCommand("/session/interrupt", threadId),

    forceStop: (threadId) => threadCommand("/session/force-stop", threadId),

    archive(threadId, archived) {
      if (!isSessionThreadId(threadId) || typeof archived !== "boolean") {
        return malformed("archive", "it needs a conversation and true or false")
      }
      return command("/session/archive", { threadId, archived })
    },

    remove(threadId) {
      if (!isSessionThreadId(threadId)) return malformed("delete", "it needs a conversation")
      return command("/session/delete", { threadId })
    },

    queue(raw: unknown): Promise<SessionCommandOutcome> {
      const checked = checkQueueCommand(raw)
      if (!checked.ok) return malformed("queue command", checked.message)
      return command(checked.value.path, checked.value.body)
    },

    respond(raw: unknown): Promise<SessionCommandOutcome> {
      const checked = checkRespondAnswer(raw)
      if (!checked.ok) return malformed("response", checked.message)
      return command("/session/requests/respond", checked.value)
    },
  }
}
