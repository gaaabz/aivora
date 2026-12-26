import {
  base64Size,
  DOCUMENT_LIMITS,
  isBase64,
  PDF_TYPE,
  type PromptAttachment,
  type PromptAttachmentMimeType,
  parsePromptDocument,
  type SessionRefusalCode,
  type TurnResult,
  WORD_TYPE,
} from "@aivora/contracts"
import type { RouteAnswer } from "./harness-routes.ts"

/**
 * The prompt route: the one way a text reaches the running session (`POST /session/prompt`).
 *
 * Until this route existed the harness was untestable by a person: the window could follow a
 * session's stream but had nothing to start a turn with, so pressing send had nowhere to go. This
 * file is that transport, and it is as thin as `harness-routes.ts`: it reads a body, hands the text
 * to the session the launch already runs, and answers the turn's own outcome. No branch here
 * decides anything about the turn — the session layer (`agent-session.ts`) owns the state machine,
 * the budget of §8 and its kill switch, and this route neither duplicates nor bypasses them.
 *
 * ## Three answers, and no invented one
 *
 *  - **accepted** — the turn finished and the session says how (`200`, the `TurnResult`'s `ok`
 *    body: the stop reason and what the turn spent),
 *  - **refused** — the session refused with its own code (`409`): `turn_in_progress` while a turn
 *    runs, `session_ended` once there is an outcome, and the end reasons themselves (`peer_closed`,
 *    `budget_exceeded`, `kill_switch`, …) when that is how the turn stopped,
 *  - **no session** — the launch started no agent, so nothing can be prompted (`409`
 *    `no_session_running`). This is a refusal with its own code and never a 500: the route exists
 *    whether or not a session does, which is what lets the window say why the composer is inert.
 *
 * A body that is not JSON, or whose `text` is absent, not a string, or blank, is `400`
 * `malformed_request` and runs no turn. A `prompt` that throws is `500` `harness_failure` with
 * legible prose: a harness defect must not read as a refusal the session made.
 *
 * ## What it does not do
 *
 * The route waits for the turn, because the turn is the answer. It sets no deadline of its own: a
 * turn ends on an event — its idle transition, the peer's death, a cancel or the kill switch — and
 * a clock that cut a long legitimate turn would be the route inventing a rule the session layer
 * deliberately does not have.
 */

/** The route this file answers; like every other route, the caller cannot choose it. */
export const SESSION_PROMPT_PATH = "/session/prompt"

/**
 * What the route needs of a session. `AgentSession` satisfies it as it is: the turn is started
 * through a session's public surface, never through its internals.
 */
export interface SessionPromptSource {
  /** Runs one turn and answers how it ended. Never resolves while a turn is still running. */
  prompt(text: string, attachments?: readonly PromptAttachment[]): Promise<TurnResult>
}

/**
 * Every refusal this route can answer with: the session's own codes, plus the three facts only the
 * transport knows (`no_session_running`, `malformed_request`, `harness_failure`).
 */
export type SessionPromptRefusalCode =
  | SessionRefusalCode
  | "no_session_running"
  | "malformed_request"
  | "harness_failure"

/**
 * The body of one answer. It mirrors the session's `TurnResult` on purpose: a client reads one
 * shape whether the turn finished or was refused, and a refusal's `code` is the word the session
 * itself used.
 */
export type SessionPromptBody =
  | TurnResult
  | { readonly ok: false; readonly refusal: { code: SessionPromptRefusalCode; message: string } }

function json(status: number, payload: SessionPromptBody): RouteAnswer {
  return { status, body: JSON.stringify(payload) }
}

function refusal(status: number, code: SessionPromptRefusalCode, message: string): RouteAnswer {
  return json(status, { ok: false, refusal: { code, message } })
}

const ALLOWED_MIME_TYPES: Readonly<Record<PromptAttachmentMimeType, true>> = {
  "image/png": true,
  "image/jpeg": true,
  "image/gif": true,
  "image/webp": true,
  "text/plain": true,
  "text/markdown": true,
  "application/json": true,
  [PDF_TYPE]: true,
  [WORD_TYPE]: true,
}

export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

export const MAX_PROMPT_REQUEST_BYTES =
  Math.ceil(
    (MAX_ATTACHMENTS * (MAX_ATTACHMENT_BYTES + DOCUMENT_LIMITS.textLength) +
      DOCUMENT_LIMITS.messagePicturesBytes) /
      3,
  ) *
    4 +
  1024 * 1024

function isAllowedMimeType(value: string): value is PromptAttachmentMimeType {
  return Object.hasOwn(ALLOWED_MIME_TYPES, value)
}

type ParsedAttachments =
  | { readonly ok: true; readonly attachments: readonly PromptAttachment[] }
  | { readonly ok: false; readonly message: string }

export function parseAttachments(value: unknown): ParsedAttachments {
  if (value === undefined) return { ok: true, attachments: [] }
  if (!Array.isArray(value)) return { ok: false, message: "attachments must be an array" }
  if (value.length > MAX_ATTACHMENTS) {
    return { ok: false, message: `attachments must hold at most ${MAX_ATTACHMENTS} items` }
  }
  const attachments: PromptAttachment[] = []
  for (const [index, item] of value.entries()) {
    const at = `attachments[${index}]`
    if (!isRecord(item)) return { ok: false, message: `${at} must be an object` }
    const { name, mimeType, data, document: raw } = item
    if (typeof name !== "string" || name.trim().length === 0) {
      return { ok: false, message: `${at}.name must be a non-blank string` }
    }
    if (typeof mimeType !== "string" || !isAllowedMimeType(mimeType)) {
      return { ok: false, message: `${at}.mimeType is not an allowed type` }
    }
    const document = raw === undefined ? undefined : parsePromptDocument(raw)
    if (
      (raw !== undefined && document === undefined) ||
      (document === undefined && mimeType === WORD_TYPE) ||
      (document !== undefined && mimeType !== WORD_TYPE && mimeType !== PDF_TYPE)
    ) {
      return { ok: false, message: `${at}.document is not a valid reading of the file` }
    }
    if (!isBase64(data) && !(data === "" && document !== undefined)) {
      return { ok: false, message: `${at}.data must be base64 without a data: prefix` }
    }
    if (base64Size(data) > MAX_ATTACHMENT_BYTES) {
      return {
        ok: false,
        message: `${at}.data must decode to at most ${MAX_ATTACHMENT_BYTES} bytes`,
      }
    }
    attachments.push({ name, mimeType, data, ...(document === undefined ? {} : { document }) })
  }
  return { ok: true, attachments }
}

type Parsed =
  | {
      readonly ok: true
      readonly text: string
      readonly attachments: readonly PromptAttachment[]
    }
  | { readonly ok: false; readonly answer: RouteAnswer }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * The body one prompt arrives in, read without trusting it. `text` is forwarded verbatim — the
 * agent receives exactly what the window sent — so the check is only that there *is* text: an
 * absent or blank one would spend a turn on nothing.
 */
function parsePrompt(body: string): Parsed {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return {
      ok: false,
      answer: refusal(400, "malformed_request", "body must be JSON: { text }"),
    }
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      answer: refusal(400, "malformed_request", "body must be a JSON object: { text }"),
    }
  }
  const text = parsed.text
  if (typeof text !== "string") {
    return { ok: false, answer: refusal(400, "malformed_request", "text must be a string") }
  }
  if (text.trim().length === 0) {
    return { ok: false, answer: refusal(400, "malformed_request", "text must not be blank") }
  }
  const attachments = parseAttachments(parsed.attachments)
  if (!attachments.ok) {
    return { ok: false, answer: refusal(400, "malformed_request", attachments.message) }
  }
  return { ok: true, text, attachments: attachments.attachments }
}

/**
 * One prompt: read it, hand it to the session this launch runs, answer what the session decided.
 *
 * `source` is `undefined` when the launch started no agent. That is the one case the route decides
 * itself, and it says so with its own code instead of pretending a session refused.
 */
export async function answerSessionPrompt(
  source: SessionPromptSource | undefined,
  body: string,
): Promise<RouteAnswer> {
  const parsed = parsePrompt(body)
  if (!parsed.ok) return parsed.answer

  if (source === undefined) {
    return refusal(
      409,
      "no_session_running",
      "no session is running: this launch started no agent, so there is nothing to prompt",
    )
  }

  let result: TurnResult
  try {
    result =
      parsed.attachments.length === 0
        ? await source.prompt(parsed.text)
        : await source.prompt(parsed.text, parsed.attachments)
  } catch (error) {
    // A prompt that throws is a harness defect, not a refusal the session made: say which, with no
    // value the caller sent echoed back.
    const message = error instanceof Error ? error.message : "the session prompt threw"
    return refusal(500, "harness_failure", message.slice(0, 200))
  }

  if (result.ok) return json(200, result)
  return json(409, result)
}
