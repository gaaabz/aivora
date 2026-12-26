import type { RegisteredCapability } from "./capability.ts"

/**
 * The permission decision at the tool-call boundary (types only, no runtime code).
 *
 * These shapes are what S4 c / the contract's §1.2 and §3 add up to: a capability may call the
 * tools it declares, and each call may touch only what its permissions grant. The check itself
 * is `apps/backend`'s `permission-gate.ts`; this file fixes the grant a caller states, the call
 * it makes, and the refusal it gets back — which is also the HTTP body a transport sends. The
 * body one call arrives in is `ToolCallHttpRequest`: the same call, plus the capability id whose
 * grant the harness resolves from its own state.
 *
 * Two rules are visible in the shapes:
 *  - a missing grant is a name from the contract, not prose: `fs.write`, `net.hosts`, `secrets`,
 *    `process.spawn`, `ui`, `fs.read`, and `tools` for a tool the capability never declared,
 *  - the refusal names the tool and the missing grant and nothing else. The arguments are
 *    digested for the audit (§7) and never carried back to the caller.
 */

/**
 * The contract names a refusal can report as missing: the six §1.2 permissions a tool call can
 * require, plus §3's `tools` grant for a tool id the capability does not declare.
 */
export type ToolCallMissingGrant =
  | "tools"
  | "fs.read"
  | "fs.write"
  | "net.hosts"
  | "process.spawn"
  | "secrets"
  | "ui"

/**
 * One thing a call would touch. Every target names exactly one contract permission, so a
 * refusal can report which one was missing without a second mapping table.
 *
 * `agent.context` is deliberately absent: contributing context (§3) is not something a tool
 * call touches at the boundary, it is a grant its output is measured against.
 */
export type ToolCallTarget =
  | { readonly permission: "fs.read"; readonly path: string }
  | { readonly permission: "fs.write"; readonly path: string }
  | { readonly permission: "net.hosts"; readonly host: string }
  | { readonly permission: "secrets"; readonly handle: string }
  | { readonly permission: "process.spawn" }
  | { readonly permission: "ui" }

/** One call a capability wants to make, as the harness sees it before anything runs. */
export interface ToolCallRequest {
  /** The tool id the call names; a tool the capability does not declare is refused. */
  readonly tool: string
  /** JSON data: canonicalised and digested for the audit, never stored or echoed (§7). */
  readonly arguments: unknown
  /** What the call would touch; absent means it touches nothing beyond itself. */
  readonly targets?: readonly ToolCallTarget[]
}

/**
 * The body of one `POST` to the tool-dispatch route: the capability that is calling, the tool it
 * names, and the call itself. It carries no permissions — the harness resolves the grant from its
 * own state — so a caller cannot widen what it was granted by asking for more.
 */
export interface ToolCallHttpRequest {
  /** The capability id whose grant the call is judged against. */
  readonly capabilityId: string
  /** The tool id the call names. */
  readonly tool: string
  /** JSON data: digested for the audit and never stored or echoed (§7). */
  readonly arguments: unknown
  /** What the call would touch; absent means it touches nothing beyond itself. */
  readonly targets?: readonly ToolCallTarget[]
}

/**
 * What a session gives one capability: the registered capability (its id, version and §1.2
 * permissions) and the tool ids it may call (§3 `tools`).
 *
 * The grant is not a second capability shape: it reuses the registry's own record and adds only
 * the session-scoped tool list the contract describes.
 */
export interface ToolCallGrant {
  readonly capability: RegisteredCapability
  readonly tools: readonly string[]
}

/** §4 c's refusal code. One code: a tool call is permitted or it is `permission_denied`. */
export interface PermissionDeniedError {
  readonly code: "permission_denied"
  readonly tool: string
  readonly missing: ToolCallMissingGrant
}

/**
 * The 403 body, exactly: `{"error":{"code":"permission_denied","tool":"<id>","missing":"<permission>"}}`.
 * Three fields, so a caller can branch on it and a log can hold it without leaking anything.
 */
export interface PermissionDeniedBody {
  readonly error: PermissionDeniedError
}

/**
 * A refused tool call, in the shape the rest of the backend carries refusals in: a machine
 * code, the dotted field that carried the ungranted target, legible prose, and the HTTP
 * status and body a transport sends unchanged.
 */
export interface PermissionRefusal {
  readonly code: "permission_denied"
  readonly status: 403
  /** Dotted path of the offending part of the call: `tool`, or `targets.<n>`. */
  readonly field: string
  readonly message: string
  readonly body: PermissionDeniedBody
}
