import type {
  CapabilityPermissions,
  PermissionRefusal,
  ToolCallGrant,
  ToolCallMissingGrant,
  ToolCallRequest,
  ToolCallTarget,
} from "@aivora/contracts"
import type { AuditLog } from "./audit-log.ts"
import { argumentsDigest } from "./canonical-json.ts"
import { grantsPath } from "./scope-paths.ts"

/**
 * The permission check on the harness side of every tool call (S4 c / T4).
 *
 * `docs/HARNESS-CONTRACT.md` §1.2 says what a capability may touch and §3 says what a session
 * granted it. This file joins the two into one decision, taken **before** anything runs, for
 * every call:
 *
 *  - a call whose tool the capability does not declare is refused (`missing: "tools"`),
 *  - a call that names a host, path, scope, secret handle, process or surface its permissions
 *    do not grant is refused (`missing` is that permission's name),
 *  - and every decision — allowed or refused — is appended to the audit in the same function,
 *    because a permission decision that is not recorded is not a check (§7).
 *
 * `runToolCall` is the only entry. There is no exported "decide without running" and no
 * exported "run without deciding": the check, the record and the dispatch are one path, so a
 * future caller cannot accidentally get one without the others.
 *
 * The refusal is the contract's, not an ad-hoc error string: `code: "permission_denied"`,
 * `status: 403`, and `body` exactly `{"error":{"code","tool","missing"}}` (§4 c). The
 * arguments are digested for the audit and never echoed, and neither is any value the refusal
 * does not have to name.
 *
 * What this file deliberately does not decide: whether the capability is installed, enabled or
 * has a live session. That is §1.3's lifecycle, which `capability-registry.ts` already owns;
 * this gate is handed a grant and judges the call against it.
 */

/** What a permitted call answered, and how long the dispatch took (§7 `duration`). */
export interface ToolCallAllowed<T> {
  readonly ok: true
  readonly result: T
  readonly durationMs: number
}

/**
 * The one thing this gate reads from a refusal, whichever layer produced it: the machine code
 * §7's `tool.call` record carries as `reason`.
 */
export interface ToolCallRefusalShape {
  readonly code: string
}

/** What a refused call answered: nothing ran, and the caller gets the refusal. */
export interface ToolCallRefused<R = PermissionRefusal> {
  readonly ok: false
  readonly refusal: R
}

/**
 * What one call answered. `R` is any refusal the *dispatch* may add to the gate's own: the gate's
 * `permission_denied` is always a possible answer, so the two are a union rather than a
 * substitution. Leaving `R` out (`never`) is the plain shape every pre-existing caller sees.
 */
export type ToolCallOutcome<T = unknown, R extends ToolCallRefusalShape = never> =
  | ToolCallAllowed<T>
  | ToolCallRefused<PermissionRefusal | R>

export interface ToolCallRun<T, R extends ToolCallRefusalShape = never> {
  /** The append-only audit every decision lands in (§7). */
  readonly audit: AuditLog
  /** What the session granted this capability: its §1.2 permissions and §3 tool ids. */
  readonly grant: ToolCallGrant
  /** The call the capability wants to make. */
  readonly call: ToolCallRequest
  /** Runs only when the call is permitted. Its return value is handed back unchanged. */
  readonly dispatch: (call: ToolCallRequest) => T | Promise<T>
  /** Injectable clock, so a test can pin the measured duration. Defaults to `Date.now`. */
  readonly now?: () => number
  /**
   * A dispatch that may refuse its own call, read after it answered: `undefined` means the call
   * ran, and anything else is the refusal it ends in. It exists because permission is not the only
   * way a permitted call stops — a tool whose subject refuses it (the browser's allowlist, a
   * deadline) must still be recorded as `denied` (§7) and must never be handed to the caller as a
   * success. Omitting it keeps the plain rule: a dispatch that answered was `allowed`.
   */
  readonly refusalOf?: (result: T) => R | undefined
}

/** A refusal under consideration: the permission, the offending field and the prose. */
interface Denial {
  readonly missing: ToolCallMissingGrant
  readonly field: string
  readonly message: string
}

/**
 * §1.2's permissions a tool call can name, and nothing else. Exported because the HTTP transport
 * validates a target's shape before the gate sees it: an unknown permission is a malformed
 * request there, while inside the gate it is the harness defect `readTarget` refuses loudly.
 */
export const TOOL_CALL_PERMISSIONS: readonly string[] = [
  "fs.read",
  "fs.write",
  "net.hosts",
  "secrets",
  "process.spawn",
  "ui",
]

function defect(at: string, what: string): never {
  throw new TypeError(`${at}: ${what}`)
}

/** §1.2 `net.hosts`: explicit hostnames, compared the way DNS compares them. */
function grantsHost(grants: readonly string[] | undefined, host: string): boolean {
  if (grants === undefined) return false
  const wanted = host.toLowerCase()
  return grants.some((grant) => grant.toLowerCase() === wanted)
}

/**
 * Reads one target the way the manifest reader reads a manifest: a shape that does not name a
 * contract permission is a harness defect, not a policy decision, so it fails loudly with the
 * field it came from instead of being recorded as a denial.
 */
function readTarget(target: unknown, at: string): ToolCallTarget {
  const permission = (target as { readonly permission?: unknown } | null)?.permission
  const record = target as Record<string, unknown> | null
  const text = (field: string): string => {
    const value = record?.[field]
    if (typeof value !== "string" || value.length === 0) defect(at, `${field} is required`)
    return value
  }

  if (typeof permission !== "string" || !TOOL_CALL_PERMISSIONS.includes(permission)) {
    defect(at, `permission is not one of the contract's: ${TOOL_CALL_PERMISSIONS.join(", ")}`)
  }
  switch (permission) {
    case "fs.read":
    case "fs.write":
      return { permission, path: text("path") }
    case "net.hosts":
      return { permission, host: text("host") }
    case "secrets":
      return { permission, handle: text("handle") }
    case "process.spawn":
    case "ui":
      return { permission }
    default:
      return defect(at, "permission is not one of the contract's")
  }
}

/** Which permission a target is missing, or `undefined` when the grant covers it. */
function ungrantedPermission(
  permissions: CapabilityPermissions,
  target: ToolCallTarget,
): ToolCallMissingGrant | undefined {
  switch (target.permission) {
    case "fs.read":
      return grantsPath(permissions["fs.read"], target.path) ? undefined : "fs.read"
    case "fs.write":
      return grantsPath(permissions["fs.write"], target.path) ? undefined : "fs.write"
    case "net.hosts":
      return grantsHost(permissions["net.hosts"], target.host) ? undefined : "net.hosts"
    case "secrets":
      return permissions.secrets?.includes(target.handle) === true ? undefined : "secrets"
    case "process.spawn":
      return permissions["process.spawn"] === true ? undefined : "process.spawn"
    case "ui":
      return permissions.ui === true ? undefined : "ui"
  }
}

/** What a target is, in prose a user can act on, without echoing the call's arguments. */
function describe(target: ToolCallTarget): string {
  switch (target.permission) {
    case "fs.read":
    case "fs.write":
      return `path ${target.path}`
    case "net.hosts":
      return `host ${target.host}`
    case "secrets":
      return `secret handle ${target.handle}`
    case "process.spawn":
      return "starting a process"
    case "ui":
      return "opening a surface"
  }
}

/**
 * The decision, taken before anything runs: `undefined` when the call is permitted, or the one
 * refusal that stops it. The tool declaration is checked first, then the targets in the order
 * the call named them, so the same call always gets the same refusal.
 */
function denialOf(grant: ToolCallGrant, call: ToolCallRequest): Denial | undefined {
  const capability = grant.capability.manifest
  if (!grant.tools.includes(call.tool)) {
    return {
      missing: "tools",
      field: "tool",
      message: `capability ${capability.id} does not declare tool ${call.tool}`,
    }
  }

  const targets = call.targets ?? []
  for (const [index, unnamed] of targets.entries()) {
    const field = `targets.${index}`
    const target = readTarget(unnamed, field)
    const missing = ungrantedPermission(capability.permissions, target)
    if (missing === undefined) continue
    return {
      missing,
      field,
      message: `${describe(target)} is not granted to capability ${capability.id}`,
    }
  }
  return undefined
}

/** §4 c's refusal, whole: the machine code, the field, the prose and the body to send. */
function refusalOf(call: ToolCallRequest, denial: Denial): PermissionRefusal {
  return {
    code: "permission_denied",
    status: 403,
    field: denial.field,
    message: `permission denied: ${denial.message} (missing ${denial.missing})`,
    body: {
      error: { code: "permission_denied", tool: call.tool, missing: denial.missing },
    },
  }
}

/**
 * Decides, records and — only when permitted — dispatches one tool call.
 *
 * A refused call appends its `denied` record and returns the 403 without the dispatch ever
 * being reached. A permitted call either appends `allowed` once its dispatch answered, or — when
 * the dispatch refused it (`refusalOf`) — appends `denied` with that refusal's own code and hands
 * the refusal back, so a call can never end without exactly one record. A dispatch that throws
 * appends a `failed` record before the error is let out.
 */
export async function runToolCall<T, R extends ToolCallRefusalShape = never>(
  run: ToolCallRun<T, R>,
): Promise<ToolCallOutcome<T, R>> {
  const { audit, grant, call } = run
  const now = run.now ?? Date.now
  const capabilityId = grant.capability.manifest.id
  // Digested first, for every call: the digest is what the record holds instead of the
  // arguments, and a refused call is recorded with the same evidence an allowed one is.
  const digest = argumentsDigest(call.arguments)

  const denial = denialOf(grant, call)
  if (denial !== undefined) {
    audit.append({
      event: "tool.call",
      capabilityId,
      tool: call.tool,
      argumentsDigest: digest,
      durationMs: 0,
      result: "denied",
      reason: denial.missing,
    })
    return { ok: false, refusal: refusalOf(call, denial) }
  }

  const startedAt = now()
  try {
    const result = await run.dispatch(call)
    const durationMs = now() - startedAt
    const refused = run.refusalOf?.(result)
    if (refused !== undefined) {
      audit.append({
        event: "tool.call",
        capabilityId,
        tool: call.tool,
        argumentsDigest: digest,
        durationMs,
        result: "denied",
        reason: refused.code,
      })
      return { ok: false, refusal: refused }
    }
    audit.append({
      event: "tool.call",
      capabilityId,
      tool: call.tool,
      argumentsDigest: digest,
      durationMs,
      result: "allowed",
      reason: "permitted",
    })
    return { ok: true, result, durationMs }
  } catch (error) {
    audit.append({
      event: "tool.call",
      capabilityId,
      tool: call.tool,
      argumentsDigest: digest,
      durationMs: now() - startedAt,
      result: "failed",
      reason: "dispatch-failed",
    })
    throw error
  }
}
