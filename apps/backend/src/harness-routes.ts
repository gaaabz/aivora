import type { IncomingMessage } from "node:http"
import type {
  ToolCallGrant,
  ToolCallHttpRequest,
  ToolCallRequest,
  ToolCallTarget,
} from "@aivora/contracts"
import type { AuditLog } from "./audit-log.ts"
import { runToolCall, TOOL_CALL_PERMISSIONS } from "./permission-gate.ts"

/**
 * The harness's two HTTP answers: the tool-dispatch route and the audit query (§4 c, §7).
 *
 * Both are asked for by T14's run, which had to record A2 and A3 as "not observable" because the
 * backend served `GET /healthz` alone: the criterion's `curl` and its audit query endpoint did not
 * exist. This file is that transport, and it is deliberately thin.
 *
 * ## The gate stays the only decision point
 *
 * A dispatch request names the capability, the tool and the arguments — **never its permissions**.
 * The grant is resolved here from `surface.grants`, which is this launch's own state, and handed
 * to `runToolCall`, which is the only function that both decides and records. There is no branch
 * in this file that runs a tool without the gate, and none that answers "allowed" without the
 * gate's record: `dispatch` is reachable only from inside `runToolCall`.
 *
 * What this file does decide is *shape*: a body that is not JSON, a missing field, a target that
 * does not name a §1.2 permission or an unknown capability is a malformed or unroutable request,
 * answered with a JSON error and no audit record — nothing was called, so there is nothing to
 * record. Those refusals are the transport's, phrased as `error.code` like §4 c's own body, and
 * they never echo a value the caller sent.
 *
 * ## The audit route answers the log, and can do nothing else
 *
 * `answerAuditQuery` reads `AuditLog.records()` — the append-only array's own frozen copy — and
 * serialises it unchanged and in order. There is no route here that appends, clears or rewrites,
 * so a second read cannot disturb a first one and the log only ever grows.
 */

/**
 * The largest body the dispatch route reads, in bytes. A tool call's arguments are data, not a
 * payload: one capability's whole `agent.context` grant is smaller than this. The reader keeps
 * counting past the limit and discards, so a body over the limit is refused with a legible 413
 * instead of being buffered or silently truncated.
 */
export const MAX_REQUEST_BYTES = 64 * 1024

/** What this launch may dispatch, and where its audit lives. */
export interface HarnessSurface {
  /** The append-only audit every tool call lands in, and the route's only source (§7). */
  readonly audit: AuditLog
  /** The grants this launch holds, keyed by `capability.manifest.id`. Resolved here, never sent. */
  readonly grants: readonly ToolCallGrant[]
  /** Runs an already-permitted call. Reachable only through `runToolCall`. */
  readonly dispatch: (call: ToolCallRequest, grant: ToolCallGrant) => unknown
}

/** One answer, ready to write: the status, and the body as JSON. */
export interface RouteAnswer {
  readonly status: number
  readonly body: string
}

function json(status: number, payload: unknown): RouteAnswer {
  return { status, body: JSON.stringify(payload) }
}

/** A transport refusal: the same `error.code` shape as §4 c's body, naming a field not a value. */
function refusal(status: number, code: string, detail: Record<string, unknown>): RouteAnswer {
  return json(status, { error: { code, ...detail } })
}

/** The 413 body, built here so the reader and the route write one shape between them. */
export function payloadTooLargeAnswer(limit: number = MAX_REQUEST_BYTES): RouteAnswer {
  return refusal(413, "payload_too_large", { limit })
}

type Parsed =
  | { readonly ok: true; readonly request: ToolCallHttpRequest }
  | { readonly ok: false; readonly answer: RouteAnswer }

function badRequest(
  field: string,
  message: string,
): { readonly ok: false; readonly answer: RouteAnswer } {
  return { ok: false, answer: refusal(400, "malformed_request", { field, message }) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

/**
 * One target, as §1.2 describes it: a permission and the field that permission needs. Written as
 * a switch over the contract's own list so a new permission cannot be added to the gate without
 * this reader failing to compile.
 */
function readTarget(
  entry: unknown,
  at: string,
): { readonly ok: true; readonly target: ToolCallTarget } | ReturnType<typeof badRequest> {
  if (!isRecord(entry)) return badRequest(at, "must be an object naming one permission")
  const permission = entry.permission
  if (typeof permission !== "string" || !TOOL_CALL_PERMISSIONS.includes(permission)) {
    return badRequest(`${at}.permission`, `must be one of ${TOOL_CALL_PERMISSIONS.join(", ")}`)
  }

  switch (permission) {
    case "fs.read":
    case "fs.write": {
      const path = entry.path
      if (!nonEmpty(path)) return badRequest(`${at}.path`, "is required")
      return { ok: true, target: { permission, path } }
    }
    case "net.hosts": {
      const host = entry.host
      if (!nonEmpty(host)) return badRequest(`${at}.host`, "is required")
      return { ok: true, target: { permission, host } }
    }
    case "secrets": {
      const handle = entry.handle
      if (!nonEmpty(handle)) return badRequest(`${at}.handle`, "is required")
      return { ok: true, target: { permission, handle } }
    }
    case "process.spawn":
      return { ok: true, target: { permission } }
    case "ui":
      return { ok: true, target: { permission } }
    default:
      return badRequest(`${at}.permission`, `must be one of ${TOOL_CALL_PERMISSIONS.join(", ")}`)
  }
}

function readTargets(
  value: unknown,
):
  | { readonly ok: true; readonly targets: readonly ToolCallTarget[] }
  | ReturnType<typeof badRequest> {
  if (value === undefined) return { ok: true, targets: [] }
  if (!Array.isArray(value)) return badRequest("targets", "must be an array of tool call targets")

  const targets: ToolCallTarget[] = []
  for (const [index, entry] of value.entries()) {
    const read = readTarget(entry, `targets.${index}`)
    if (!read.ok) return read
    targets.push(read.target)
  }
  return { ok: true, targets }
}

/**
 * The body one call arrives in, read without trusting it. `arguments` must be present — a call
 * with no arguments says so as `{}` — because an absent field would be silently digested as
 * something the caller did not send.
 */
function parseToolCall(body: string): Parsed {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return badRequest("body", "must be JSON")
  }
  if (!isRecord(parsed)) return badRequest("body", "must be a JSON object")

  const { capabilityId, tool } = parsed
  if (!nonEmpty(capabilityId)) return badRequest("capabilityId", "is required")
  if (!nonEmpty(tool)) return badRequest("tool", "is required")
  if (!Object.hasOwn(parsed, "arguments")) return badRequest("arguments", "is required")

  const read = readTargets(parsed.targets)
  if (!read.ok) return read

  return {
    ok: true,
    request: { capabilityId, tool, arguments: parsed.arguments, targets: read.targets },
  }
}

/**
 * One dispatch: resolve the grant this launch holds, run the call through the gate, and answer
 * what the gate decided — its 403 body verbatim when refused, the tool's result when permitted.
 */
export async function answerToolCall(surface: HarnessSurface, body: string): Promise<RouteAnswer> {
  const parsed = parseToolCall(body)
  if (!parsed.ok) return parsed.answer

  const request = parsed.request
  const grant = surface.grants.find(
    (entry) => entry.capability.manifest.id === request.capabilityId,
  )
  if (grant === undefined) {
    return refusal(404, "unknown_capability", { capabilityId: request.capabilityId })
  }

  const outcome = await runToolCall<unknown>({
    audit: surface.audit,
    grant,
    call: { tool: request.tool, arguments: request.arguments, targets: request.targets },
    dispatch: (call) => surface.dispatch(call, grant),
  })

  if (!outcome.ok) return json(outcome.refusal.status, outcome.refusal.body)
  return json(200, { result: outcome.result })
}

/** §7 "queryable": every record the log holds, in append order, digests included, args absent. */
export function answerAuditQuery(surface: HarnessSurface): RouteAnswer {
  return json(200, { records: surface.audit.records() })
}

/** What reading a request body answered: its bytes, or why they will not be read. */
export type BodyRead =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly reason: "too_large" | "aborted" }

/**
 * Reads one body up to `MAX_REQUEST_BYTES`.
 *
 * Past the limit it stops accumulating and keeps draining, then refuses once the body is over:
 * memory stays bounded at the limit whatever the body's size, nothing is ever parsed before it is
 * complete, and the answer is a legible 413 rather than a connection reset mid-request.
 */
export function readRequestBody(
  request: IncomingMessage,
  maxBytes: number = MAX_REQUEST_BYTES,
): Promise<BodyRead> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false

    const settle = (answer: BodyRead): void => {
      if (settled) return
      settled = true
      resolve(answer)
    }

    request.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    request.on("end", () =>
      settle(
        size > maxBytes
          ? { ok: false, reason: "too_large" }
          : { ok: true, body: Buffer.concat(chunks).toString("utf8") },
      ),
    )
    request.on("error", () => settle({ ok: false, reason: "aborted" }))
    request.on("aborted", () => settle({ ok: false, reason: "aborted" }))
  })
}

export function bearerTokenOf(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization
  if (typeof header !== "string") return undefined
  const match = /^Bearer +(\S+)$/i.exec(header)
  return match?.[1]
}

export function pathnameOf(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? "/", "http://127.0.0.1").pathname
  } catch {
    return ""
  }
}
