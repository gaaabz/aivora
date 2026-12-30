import type {
  InteractionMode,
  ModelSelection,
  ProviderEvent,
  ProviderId,
  RuntimeMode,
} from "@aivora/contracts"
import {
  EMPTY_THREAD_ID,
  isProviderInstanceId,
  isSessionThreadId,
  MAIN_THREAD_ID,
  type PromptReference,
  parsePromptReferences,
} from "@aivora/contracts"
import { MAX_REQUEST_BYTES, type RouteAnswer } from "../harness-routes.ts"
import {
  isRecord,
  MAX_PROMPT_REQUEST_BYTES,
  parseAttachments,
  SESSION_PROMPT_PATH,
} from "../session-prompt.ts"
import type { SessionSnapshot } from "./event-log.ts"
import type { Refusal, RespondInput, Result, SessionOrchestrator } from "./orchestrator.ts"
import { SessionThreads } from "./threads.ts"

export type SessionSource = SessionOrchestrator | SessionThreads

type Handler = (
  orchestrator: SessionOrchestrator,
  body: Record<string, unknown>,
  source: SessionSource,
) => Promise<Result>

const PROVIDERS: readonly string[] = ["claude", "codex", "acp"]
const RUNTIME_MODES: readonly string[] = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]
const INTERACTION_MODES: readonly string[] = ["default", "plan"]
const DISPATCHES: readonly string[] = ["queue", "steer"]

class Malformed extends Error {}

function malformed(message: string): never {
  throw new Malformed(message)
}

function json(status: number, payload: unknown): RouteAnswer {
  return { status, body: JSON.stringify(payload) }
}

function refusalAnswer(status: number, code: string, message: string): RouteAnswer {
  return json(status, { ok: false, refusal: { code, message } })
}

function stringField(body: Record<string, unknown>, key: string, blankAllowed = false): string {
  const value = body[key]
  if (typeof value !== "string" || (!blankAllowed && value.trim().length === 0)) {
    return malformed(`${key} must be a non-blank string`)
  }
  return value
}

function enumField<T extends string>(
  body: Record<string, unknown>,
  key: string,
  allowed: readonly string[],
): T | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  if (typeof value !== "string" || !allowed.includes(value)) {
    return malformed(`${key} must be one of: ${allowed.join(", ")}`)
  }
  return value as T
}

function selectionField(value: unknown): ModelSelection | undefined {
  if (value === undefined) return undefined
  if (
    !isRecord(value) ||
    typeof value.provider !== "string" ||
    !PROVIDERS.includes(value.provider)
  ) {
    return malformed("selection.provider must be one of: claude, codex, acp")
  }
  if (value.instanceId !== undefined && !isProviderInstanceId(value.instanceId)) {
    return malformed("selection.instanceId is not a valid provider instance id")
  }
  if (typeof value.model !== "string" || value.model.trim().length === 0) {
    return malformed("selection.model must be a non-blank string")
  }
  const options = value.options === undefined ? [] : value.options
  const valid =
    Array.isArray(options) &&
    options.every(
      (option) =>
        isRecord(option) &&
        typeof option.id === "string" &&
        (typeof option.value === "string" || typeof option.value === "boolean"),
    )
  if (!valid) return malformed("selection.options must be a list of { id, value }")
  return {
    provider: value.provider as ProviderId,
    ...(value.instanceId === undefined ? {} : { instanceId: value.instanceId }),
    model: value.model,
    options,
  } as ModelSelection
}

function referencesField(value: unknown): readonly PromptReference[] {
  return parsePromptReferences(value) ?? malformed("references must be a list of references")
}

function respondInput(body: Record<string, unknown>): RespondInput {
  if (body.answers !== undefined) {
    if (!isRecord(body.answers)) return malformed("answers must be an object")
    return { answers: body.answers as Extract<RespondInput, { answers: unknown }>["answers"] }
  }
  const decision = stringField(body, "decision")
  if (body.feedback !== undefined && typeof body.feedback !== "string") {
    return malformed("feedback must be a string")
  }
  return {
    decision: decision as Extract<RespondInput, { decision: unknown }>["decision"],
    ...(body.feedback === undefined ? {} : { feedback: body.feedback }),
  }
}

const HANDLERS: Readonly<Record<string, Handler>> = {
  "/session/prompt": async (orchestrator, body) => {
    const text = stringField(body, "text")
    const attachments = parseAttachments(body.attachments)
    if (!attachments.ok) return malformed(attachments.message)
    const selection = selectionField(body.selection)
    const runtimeMode = enumField<RuntimeMode>(body, "runtimeMode", RUNTIME_MODES)
    const interactionMode = enumField<InteractionMode>(body, "interactionMode", INTERACTION_MODES)
    const dispatch = enumField<"queue" | "steer">(body, "dispatch", DISPATCHES)
    const clientId = body.clientId === undefined ? undefined : stringField(body, "clientId")
    const result = await orchestrator.prompt({
      text,
      ...(selection === undefined ? {} : { selection }),
      ...(runtimeMode === undefined ? {} : { runtimeMode }),
      ...(interactionMode === undefined ? {} : { interactionMode }),
      ...(dispatch === undefined ? {} : { dispatch }),
      ...(clientId === undefined ? {} : { clientId }),
      attachments: attachments.attachments,
      references: referencesField(body.references),
    })
    return result.ok ? { ...result, usage: { tokens: 0, costUsd: 0 } } : result
  },
  "/session/interrupt": (orchestrator) => orchestrator.interrupt(),
  "/session/force-stop": (orchestrator) => orchestrator.forceStop(),
  "/session/queue/promote": (orchestrator, body) =>
    orchestrator.promote(stringField(body, "runId")),
  "/session/queue/edit": (orchestrator, body) =>
    orchestrator.edit(
      stringField(body, "runId"),
      stringField(body, "text"),
      referencesField(body.references),
    ),
  "/session/queue/cancel": (orchestrator, body) => orchestrator.cancel(stringField(body, "runId")),
  "/session/queue/resume": (orchestrator) => orchestrator.resume(),
  "/session/requests/respond": (orchestrator, body) =>
    orchestrator.respond(stringField(body, "requestId"), respondInput(body)),
  "/session/archive": async (orchestrator, body) => {
    stringField(body, "threadId")
    if (typeof body.archived !== "boolean") return malformed("archived must be a boolean")
    return orchestrator.setArchived(body.archived)
  },
  "/session/delete": async (_orchestrator, body, source) => {
    const id = stringField(body, "threadId")
    return source instanceof SessionThreads
      ? source.remove(id)
      : malformed("there are no separate conversations to delete")
  },
}

function threadField(value: unknown): string {
  if (value === undefined || value === null) return MAIN_THREAD_ID
  return isSessionThreadId(value) ? value : malformed("threadId is not a valid thread id")
}

function threadFor(source: SessionSource, path: string, id: string): SessionOrchestrator | Refusal {
  if (!(source instanceof SessionThreads)) return source
  if (path !== SESSION_PROMPT_PATH) {
    return (
      source.get(id) ?? {
        ok: false,
        code: "no_session_running",
        message: `thread ${id} does not exist`,
      }
    )
  }
  if (id === EMPTY_THREAD_ID) return malformed("a prompt needs a thread of its own")
  source.releaseIdle(id)
  return source.ensure(id)
}

export function isSessionPostPath(path: string): boolean {
  return Object.hasOwn(HANDLERS, path)
}

export function sessionPostLimit(path: string): number {
  return path === SESSION_PROMPT_PATH ? MAX_PROMPT_REQUEST_BYTES : MAX_REQUEST_BYTES
}

function statusOf(refusal: Refusal): number {
  return refusal.code === "run_not_found" ? 404 : 409
}

export async function answerSessionPost(
  source: SessionSource,
  path: string,
  rawBody: string,
): Promise<RouteAnswer> {
  const handler = HANDLERS[path]
  if (handler === undefined) return refusalAnswer(404, "malformed_request", "unknown route")
  let parsed: unknown
  try {
    parsed = rawBody.trim().length === 0 ? {} : JSON.parse(rawBody)
  } catch {
    return refusalAnswer(400, "malformed_request", "body must be JSON")
  }
  if (!isRecord(parsed))
    return refusalAnswer(400, "malformed_request", "body must be a JSON object")
  try {
    const thread = threadFor(source, path, threadField(parsed.threadId))
    const result = "ok" in thread ? thread : await handler(thread, parsed, source)
    return result.ok
      ? json(200, result)
      : refusalAnswer(statusOf(result), result.code, result.message)
  } catch (error) {
    if (error instanceof Malformed) return refusalAnswer(400, "malformed_request", error.message)
    throw error
  }
}

export function readSessionAttachment(
  source: SessionSource,
  query: URLSearchParams,
): Buffer | undefined {
  const threadId = query.get("thread")
  if (!isSessionThreadId(threadId)) return undefined
  const thread = source instanceof SessionThreads ? source.get(threadId) : source
  return thread?.readImage(query.get("id") ?? "")
}

export function parseLastEventId(header: string | undefined): number | undefined {
  return header !== undefined && /^\d+$/.test(header.trim()) ? Number(header) : undefined
}

function frame(seq: number, event: string, data: unknown): string {
  return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

export function openSessionEvents(
  source: SessionSource,
  lastEventId: number | undefined,
  write: (chunk: string) => void,
  threadId: string = MAIN_THREAD_ID,
): () => void {
  const several = source instanceof SessionThreads
  const releaseThreads = several
    ? source.follow((threads) =>
        write(`event: session.threads\ndata: ${JSON.stringify(threads)}\n\n`),
      )
    : undefined
  const orchestrator = several ? source.ensure(threadId) : source
  const release = orchestrator.follow(lastEventId, {
    snapshot: (snapshot: SessionSnapshot) =>
      write(frame(snapshot.seq, "provider.snapshot", snapshot)),
    event: (event: ProviderEvent) => write(frame(event.seq, "provider.event", event)),
  })
  return () => {
    releaseThreads?.()
    release()
  }
}
