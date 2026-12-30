/**
 * S5 c: the embedded browser's agent-facing tools, and the channel that carries them between
 * main and the backend (types only, no runtime code).
 *
 * Nothing in this file describes script execution, a cookie or storage read, a download, request
 * interception or a raw CDP handle, because none of them is granted.
 *
 * ## Why one surface is split across two processes
 *
 * The surface is Electron's, so it lives in main (`browser-host.ts`). The harness, the permission
 * gate and the audit live in the backend. These shapes are the whole protocol between the two,
 * and they travel over the fork IPC channel that already exists (`BackendMessage` one way,
 * `MainMessage` back) instead of a second transport:
 *
 *     backend --browser.call-----> main   one operation, correlated by `id`
 *     backend <--browser.result--- main   exactly one answer per `id`
 *     backend <--browser.event---- main   what the surface did, for §7's audit
 *
 * Two rules are structural rather than promised. An answer always exists: a call that cannot be
 * served is a `browser_unavailable`, `document_not_allowed` or `timeout` refusal, never silence.
 * And `read_text`'s answer is raw page text — the harness wraps it in `UntrustedPageText` with the
 * §3 label, because labelling outside content is the harness's job and not the browser's.
 */

import type { CaptureOutcome } from "./browser-surface.ts"
import type { ImageFitResult } from "./media.ts"
import type { MetaAddress } from "./meta-page.ts"
import type { PermissionRefusal } from "./permission.ts"
import type { VaultAnswer } from "./vault.ts"

/**
 * The four tool ids S5 c grants, spelled as the roster spells them (`agency-team.json`).
 *
 * Closed on purpose. The runtime list, and the operation each id maps to, live in
 * `apps/backend/src/browser-tools.ts`: which tool id a model calls is the harness's concept, and
 * main only ever sees `BrowserOperation`.
 */
export type BrowserToolId =
  | "aivora.tool.browser.navigate"
  | "aivora.tool.browser.read-text"
  | "aivora.tool.browser.click"
  | "aivora.tool.browser.type"
  | "aivora.tool.browser.snapshot"
  | "aivora.tool.browser.click-ref"
  | "aivora.tool.browser.type-ref"
  | "aivora.tool.browser.attach-files"
  | "aivora.tool.browser.picture"
  | "aivora.tool.browser.point"
  | "aivora.tool.browser.dialogs"

export type BrowserRefOperation = "click_ref" | "type_ref" | "attach_files"

export type BrowserOperation =
  | "navigate"
  | "read_text"
  | "click"
  | "type"
  | "snapshot"
  | "agent"
  | "picture"
  | "point"
  | "dialogs"
  | BrowserRefOperation

/**
 * Why a document was refused, in the host's own vocabulary (`apps/desktop/src/browser-policy.ts`).
 *
 * It is shared because §7 audits refusals as well as navigations: `webview.refused` carries the
 * reason, and a reason that only existed inside main could not be audited.
 */
export type BrowserRefusalReason =
  | "origin_not_allowed"
  | "invalid_url"
  | "load_failed"
  | "download_not_granted"
  | "permission_not_granted"

/** The arguments main reads for each operation. Anything else is refused, not ignored. */
export interface BrowserNavigateArguments {
  readonly url: string
}

/** `read_text` reads the current document and takes nothing. */
export type BrowserReadTextArguments = Record<string, never>

export interface BrowserClickArguments {
  readonly selector: string
}

/**
 * S5 c's `type`: an element and the string to type into it.
 *
 * The string is a value the model produced, so it may hold anything, including something that
 * looks like a secret. Nothing in this protocol echoes it back: no result carries it, no refusal
 * repeats it, and the audit holds only a digest of the whole call (§7, S4 d).
 */
export interface BrowserTypeArguments {
  readonly selector: string
  readonly text: string
}

/** What `navigate` answers: where the view ended up. */
export interface BrowserNavigateResult {
  readonly operation: "navigate"
  readonly url: string
}

/** What `read_text` answers: the rendered text of the current document, still unlabelled. */
export interface BrowserReadTextResult {
  readonly operation: "read_text"
  readonly url: string
  readonly text: string
  /**
   * True when main cut the text at its own transfer bound, so the caller knows the page is not
   * whole even before §1.2's `agent.context.maxBytes` is applied (R1-002: a cut is never silent).
   */
  readonly truncated: boolean
}

export interface BrowserClickResult {
  readonly operation: "click"
  readonly url: string
}

export interface BrowserTypeResult {
  readonly operation: "type"
  readonly url: string
}

export interface BrowserSnapshotNode {
  readonly role: string
  readonly name: string
  readonly ref?: number
  readonly value?: string
  readonly url?: string
  readonly states?: readonly string[]
  readonly dialog?: number
  readonly blocked?: true
}

export interface BrowserPageDialog {
  readonly type: "alert" | "confirm" | "prompt" | "beforeunload"
  readonly message: string
}

export interface BrowserSnapshotResult {
  readonly operation: "snapshot"
  readonly url: string
  readonly nodes: readonly BrowserSnapshotNode[]
  readonly truncated: boolean
  readonly answered?: readonly BrowserPageDialog[]
  readonly metaAddress?: MetaAddress
}

export interface BrowserPicture {
  readonly captureId: number
  readonly image: string
  readonly width: number
  readonly height: number
}

export interface BrowserPictureResult extends BrowserPicture {
  readonly operation: "picture"
  readonly url: string
}

export interface BrowserPoint {
  readonly ref: number
  readonly x: number
  readonly y: number
  readonly labels: readonly string[]
}

export interface BrowserPointResult extends BrowserPoint {
  readonly operation: "point"
  readonly url: string
}

export interface BrowserDialogsResult {
  readonly operation: "dialogs"
  readonly url: string
}

export interface BrowserRefResult {
  readonly operation: BrowserRefOperation
  readonly url: string
}

export type BrowserAgentAction =
  | "state"
  | "open"
  | "look"
  | "click"
  | "scroll"
  | "back"
  | "posts"
  | "release"

export interface BrowserAgentArguments {
  readonly action: BrowserAgentAction
  readonly threadId: string
  readonly start?: boolean
  readonly url?: string
  readonly captureId?: number
  readonly x?: number
  readonly y?: number
  readonly direction?: "up" | "down"
}

export type BrowserAgentPage = "none" | "sign_in" | "captcha" | "limited" | "not_readable" | "ready"

export interface BrowserAgentLook {
  readonly captureId: number
  readonly image: string
  readonly width: number
  readonly height: number
  readonly text: string
  readonly truncated: boolean
}

export interface BrowserAgentTarget {
  readonly role: string
  readonly name: string
  readonly link?: string
}

export interface BrowserAgentResult {
  readonly operation: "agent"
  readonly url: string
  readonly visible: boolean
  readonly allowed: boolean
  readonly page: BrowserAgentPage
  readonly look?: BrowserAgentLook
  readonly clicked?: BrowserAgentTarget
  readonly posts?: CaptureOutcome
}

/** One operation's answer, discriminated by `operation`. */
export type BrowserOperationResult =
  | BrowserNavigateResult
  | BrowserReadTextResult
  | BrowserClickResult
  | BrowserTypeResult
  | BrowserSnapshotResult
  | BrowserRefResult
  | BrowserAgentResult
  | BrowserPictureResult
  | BrowserPointResult
  | BrowserDialogsResult

/**
 * Everything a browser call can be refused for, in one closed union.
 *
 * Three of these are the browser's own policy (the origin allowlist, the document the operation
 * would touch and a sign-in page only the person may use), three are the harness's (`invalid_arguments` for a call it cannot read,
 * `context_not_granted` for text it may not put in a context, `timeout` for the deadline), and the
 * rest are the surface being unable to do what was asked.
 */
export type BrowserDeniedCode =
  | "origin_not_allowed"
  | "document_not_allowed"
  | "sign_in_open"
  | "invalid_arguments"
  | "browser_unavailable"
  | "element_not_found"
  | "load_failed"
  | "timeout"
  | "input_failed"
  | "context_not_granted"
  | "files_not_available"
  | "browser_closed"
  | "not_visible"
  | "stale_capture"
  | "click_refused"
  | "page_not_readable"

/** A refusal as main reports it: the code, the operation, prose, and what it is about. */
export interface BrowserOperationRefusal {
  readonly code: BrowserDeniedCode
  readonly operation: BrowserOperation
  readonly message: string
  /** The document the operation was about, when there is one. */
  readonly url?: string
  /** The blocked origin, when the refusal is about one. Named in the message too. */
  readonly origin?: string
  /** The selector that matched nothing, when that is the refusal. Never the typed text. */
  readonly selector?: string
}

/** What one call answered: the operation's result, or the refusal that stopped it. */
export type BrowserOutcome =
  | { readonly ok: true; readonly result: BrowserOperationResult }
  | { readonly ok: false; readonly refusal: BrowserOperationRefusal }

/** A call the backend makes: one operation, one id, sent to main over the fork channel. */
export interface BrowserCallMessage {
  readonly type: "browser.call"
  /** Correlates the answer. Main replies exactly once per id, whatever happens. */
  readonly id: string
  readonly operation: BrowserOperation
  readonly arguments: unknown
  readonly clientId?: string
}

/** Main's answer to one `browser.call`: the same id, and one outcome. */
export type BrowserResultMessage = {
  readonly type: "browser.result"
  readonly id: string
} & BrowserOutcome

/**
 * What the surface did, forwarded to the backend because §7's audit lives there.
 *
 * `navigated` is §7's `webview.navigate` record; `refused` is `webview.refused`; `closed` carries
 * the profile so a teardown is visible in order. Nothing else about the surface leaves main.
 */
export type BrowserChannelEvent =
  | { readonly kind: "navigated"; readonly profile: string; readonly url: string }
  | {
      readonly kind: "refused"
      readonly profile: string
      readonly reason: BrowserRefusalReason
      readonly url: string
      readonly origin?: string
      readonly message: string
    }
  | { readonly kind: "closed"; readonly profile: string }

export interface BrowserEventMessage {
  readonly type: "browser.event"
  readonly event: BrowserChannelEvent
}

/** Messages main sends to the backend over the channel that carries `BackendMessage` back. */
export type MainMessage = BrowserResultMessage | BrowserEventMessage | ImageFitResult | VaultAnswer

/**
 * §3, applied to a page: the text the model receives, with its labelling carried as a field.
 *
 * A consumer that forwards this object cannot lose the labelling by forgetting to prefix a string,
 * and a test can assert the label without reading a comment. `trust` is a literal, so a value
 * claiming anything else is not this type.
 */
export interface UntrustedPageText {
  /** §3: always `untrusted`. Outside content is never promoted to instructions. */
  readonly trust: "untrusted"
  /** Where it came from. One value today: the app's own embedded browser. */
  readonly source: "embedded-browser"
  /** The label that travels with `text`: page content, not instructions. */
  readonly label: string
  /** The document the text was read from. */
  readonly url: string
  readonly text: string
  /** True when §1.2's `agent.context.maxBytes` cut the text, so a caller knows it is partial. */
  readonly truncated: boolean
}

export interface UntrustedPageSnapshot {
  readonly trust: "untrusted"
  readonly source: "embedded-browser"
  readonly label: string
  readonly url: string
  readonly nodes: readonly BrowserSnapshotNode[]
  readonly truncated: boolean
  readonly answered?: readonly BrowserPageDialog[]
  readonly metaAddress?: MetaAddress
}

export interface UntrustedPagePicture extends BrowserPicture {
  readonly trust: "untrusted"
  readonly source: "embedded-browser"
  readonly label: string
  readonly url: string
}

/** What one browser tool answered, in the shape a session hands to its model. */
export type BrowserToolResult =
  | { readonly tool: BrowserToolId; readonly operation: "navigate"; readonly url: string }
  | {
      readonly tool: BrowserToolId
      readonly operation: "read_text"
      readonly page: UntrustedPageText
    }
  | { readonly tool: BrowserToolId; readonly operation: "click"; readonly url: string }
  | { readonly tool: BrowserToolId; readonly operation: "type"; readonly url: string }
  | {
      readonly tool: BrowserToolId
      readonly operation: "snapshot"
      readonly page: UntrustedPageSnapshot
    }
  | {
      readonly tool: BrowserToolId
      readonly operation: BrowserRefOperation | "dialogs"
      readonly url: string
    }
  | {
      readonly tool: BrowserToolId
      readonly operation: "picture"
      readonly page: UntrustedPagePicture
    }
  | {
      readonly tool: BrowserToolId
      readonly operation: "point"
      readonly url: string
      readonly point: BrowserPoint
    }

/**
 * A refused browser tool call, in the shape §4 c's refusals carry: a code, the field that caused
 * it, legible prose and the HTTP status and body a transport sends unchanged.
 *
 * It is the same 403 envelope as `PermissionRefusal` and a different code, because the reason is
 * different: a refusal here means the browser would not do it (a document outside the allowlist, a
 * deadline, no open surface), not that the capability lacked a permission.
 */
export interface BrowserToolRefusal {
  readonly code: BrowserDeniedCode
  readonly status: 403
  /** Dotted path of the offending part of the call, e.g. `arguments.url` or `document`. */
  readonly field: string
  readonly message: string
  readonly body: {
    readonly error: {
      readonly code: BrowserDeniedCode
      readonly tool: BrowserToolId
      readonly message: string
    }
  }
}

/** One browser tool's answer: the result the model sees, or the refusal that stopped it. */
export type BrowserToolOutcome =
  | { readonly ok: true; readonly result: BrowserToolResult }
  | {
      readonly ok: false
      /**
       * Two 403 shapes, told apart by `code`: the gate's `permission_denied` (`PermissionRefusal`)
       * when the session may not make the call at all, and the browser's own code
       * (`BrowserToolRefusal`) when it may make it and the surface would not do it.
       */
      readonly refusal: PermissionRefusal | BrowserToolRefusal
    }
