import {
  type BrowserCallMessage,
  type BrowserChannelEvent,
  type BrowserEventMessage,
  type BrowserOperation,
  type BrowserOperationRefusal,
  type BrowserOutcome,
  type BrowserRefOperation,
  isClientId,
  type MainMessage,
  META_ORIGINS,
} from "@aivora/contracts"
import type { WebContents } from "electron"
import type { BrowserAgent } from "./browser-agent.ts"
import type { BrowserEvent, BrowserHost } from "./browser-host.ts"
import { checkNavigation, createOriginAllowlist, recordedUrl } from "./browser-policy.ts"
import { type AxNode, axText, isTextField, pageNodes, withFieldValues } from "./browser-snapshot.ts"

/**
 * S5 c/T12: main's end of the browser channel — its operations, served against the surface.
 *
 * The backend holds the harness, the permission gate and the audit; the surface is Electron's and
 * lives here. `browser-channel.ts` in the backend is the other end: it sends one `browser.call` and
 * is bounded by its own round-trip deadline, and this file answers exactly one `browser.result` per
 * call, whatever happens. It also forwards the surface's own observations (`navigated`, `refused`,
 * `closed`) so §7's audit, which lives in the backend, can record them.
 *
 * ## What an agent can and cannot reach through here
 *
 * Nothing here evaluates an expression the model wrote, hands out a CDP handle, reads a cookie or a
 * storage entry, downloads or intercepts a request; there is no operation for any of them.
 *
 * ## The two security decisions this file makes
 *
 * **The document check comes first.** Every operation except `navigate` refuses — before it touches
 * anything — unless the view's current document is one the profile's allowlist admits
 * (`BrowserHost.checkDocument`). A view that somehow ended up somewhere else can therefore not be
 * clicked, read or typed into, and the refusal names the blocked origin.
 *
 * **No model text becomes code.** The three expressions below are fixed strings in this file:
 * geometry, focus and the page's rendered text. The one value that varies — the selector — is
 * embedded with `JSON.stringify`, so it is always a JavaScript string literal and never an
 * expression. Input itself is dispatched as real input events through the host's automation channel
 * (CDP, per H-010): `Input.dispatchMouseEvent` at the element's own coordinates and
 * `Input.insertText` into the element that was focused, never an in-page `click()` the harness
 * fabricated. §5's "never injects content or scripts into a page it did not author" is why the
 * harness evaluates only these read-only expressions and never writes to a page.
 *
 * ## Bounded, because a live page can be busy
 *
 * A page whose renderer is stuck would otherwise hold an answer forever, and the backend would hold
 * a call open behind it. Every operation is raced against a deadline here, and a page that misses
 * it answers `timeout` — a legible refusal the audit records as `denied`, never silence. That
 * answer is final: a call the deadline answered abandons its input, so a page that recovers
 * afterwards does not receive the click or the text the caller was already told had failed
 * (R4-side-effects-after-timeout).
 */

/**
 * Eight seconds, and shorter than the backend's ten **on purpose** (R4-equal-default-deadlines).
 *
 * The backend starts its timer when it sends the call, which is strictly before this end can
 * receive it, so an equal bound here could never be delivered: the answer would always cross the
 * channel after the backend had already refused the call as a `timeout`. Main's bound therefore
 * expires first, with two seconds of margin for the answer to travel, and the backend keeps its
 * longer one as the bound on a channel that stopped answering at all. Ten seconds remains the
 * figure that belongs to a local page load, a click and a read never being a model's turn.
 */
const DEFAULT_DEADLINE_MS = 8_000

/** CDP's version for this host; the only protocol this file speaks. */
const CDP_VERSION = "1.3"

/**
 * The most page text one read transfers, in UTF-8 bytes (S5 c, R1-002).
 *
 * A page has no upper bound of its own, and a read crosses two process boundaries before §1.2's
 * `agent.context.maxBytes` ever sees it: the CDP value into main, and main's answer into the
 * backend. Both allocated the whole string, so a 40 MB page was 40 MB in each process — and a read
 * that timed out still completed the allocation afterwards. The bound therefore sits where the
 * bytes are produced, inside the page's own evaluation, so the string that is serialised is already
 * cut; nothing larger than this ever exists on either side of the channel.
 *
 * 64 KiB is twice the largest `agent.context` budget any worker declares, so the harness's own cut
 * stays the one a caller usually sees, and this one only answers "the page was enormous".
 */
const MAX_PAGE_TEXT_BYTES = 65_536

const SIGN_IN = "sign_in"

export const SIGN_IN_FIELDS = [
  'input[type="password"]',
  'input[name="pass"]',
  'input[name="password"]',
  'input[name="approvals_code"]',
  'input[name="verificationCode"]',
  'input[autocomplete~="current-password"]',
  'input[autocomplete~="new-password"]',
  'input[autocomplete~="one-time-code"]',
].join(",")

const SIGN_IN_CHECK = `document.querySelector(${JSON.stringify(SIGN_IN_FIELDS)}) !== null`

const FIELD_TEXT = `function () {
  return String((this.value === undefined ? this.innerText : this.value) || "").slice(0, 8192)
}`

const POINT_AT = `function () {
  this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
  const box = this.getBoundingClientRect()
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  const top = document.elementFromPoint(x, y)
  return { x, y, reachable: top !== null && (this.contains(top) || top.contains(this)) }
}`

const FOCUS_FIELD = `function () {
  this.focus()
  if ((this.value === undefined ? this.innerText : this.value) !== "") {
    if (typeof this.select === "function") this.select()
    else window.getSelection().selectAllChildren(this)
  }
  return this.contains(document.activeElement)
}`

const AGENT_ALLOWLIST = createOriginAllowlist(META_ORIGINS)

const MAX_FIELDS = 40
const FILE_CHOOSER_MS = 4_000
const KEYS_TEXT = /^[\x20-\x7e]{1,20}$/

const SIGN_IN_GUARD = `if (document.querySelector(${JSON.stringify(SIGN_IN_FIELDS)}) !== null) return ${JSON.stringify(SIGN_IN)}`

/**
 * The page's rendered text, cut to `MAX_PAGE_TEXT_BYTES` **in the page**, with the cut reported.
 *
 * The bound cannot be applied after the transfer: by then the whole page has already crossed. So
 * the expression reads `innerText`, measures it, and — only when it is too large — decodes a prefix
 * of its bytes and trims a partial character at the end (`fatal` decoding throws on one, and at
 * most three bytes are involved). The answer is `{ text, truncated }`: a caller that receives
 * `truncated: true` knows the page was cut, which is the difference between a bounded read and a
 * silently short one.
 */
const PAGE_TEXT_EXPRESSION = `(() => {
  ${SIGN_IN_GUARD}
  const body = document.body
  if (body === null) return { text: "", truncated: false }
  const text = body.innerText || body.textContent || ""
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= ${String(MAX_PAGE_TEXT_BYTES)}) return { text, truncated: false }
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let end = ${String(MAX_PAGE_TEXT_BYTES)}
  while (end > 0) {
    try {
      return { text: decoder.decode(bytes.subarray(0, end)), truncated: true }
    } catch (error) {
      end -= 1
    }
  }
  return { text: "", truncated: true }
})()`

/** Where the element is, in CSS pixels, for a real click at its own coordinates. */
function boxExpression(selector: string): string {
  return `(() => { ${SIGN_IN_GUARD}; const element = document.querySelector(${JSON.stringify(selector)}); if (element === null) return null; element.scrollIntoView({ block: "center", inline: "center" }); const box = element.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })()`
}

/** Focuses the element the selector names, and says whether the focus took. */
function focusExpression(selector: string): string {
  return `(() => { ${SIGN_IN_GUARD}; const element = document.querySelector(${JSON.stringify(selector)}); if (element === null) return false; element.focus(); return document.activeElement === element })()`
}

export interface BrowserServiceOptions {
  /** The host that owns the surface: `undefined` before the window exists, or once it is gone. */
  readonly host: () => BrowserHost | undefined
  /** Sends one message to the backend child over the fork channel that already exists. */
  readonly post: (message: MainMessage) => void
  readonly pieceFiles?: (
    clientId: string,
    piece: { readonly pieceId: string; readonly revision: number },
  ) => Promise<readonly string[]>
  readonly agent?: Pick<BrowserAgent, "run">
  /** How long one operation inside a live page may take before it is refused as a `timeout`. */
  readonly deadlineMs?: number
  /** Where a dropped message is reported. Defaults to silence. */
  readonly onLog?: (line: string) => void
}

export interface BrowserService {
  /** The bound every operation is held to, for a caller that has to report it. */
  readonly deadlineMs: number
  /**
   * Serves one message from the backend. Anything that is not a `browser.call` is ignored; a call
   * always gets exactly one `browser.result`, including when the answer is "no browser is open".
   */
  handle(message: unknown): Promise<void>
  /** Forwards one observation of the surface, for the audit that lives in the backend (§7). */
  forward(event: BrowserEvent): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function refusal(
  operation: BrowserOperation,
  code: BrowserOperationRefusal["code"],
  message: string,
  extra: { url?: string; origin?: string; selector?: string } = {},
): BrowserOutcome {
  return { ok: false, refusal: { code, operation, message, ...extra } }
}

/**
 * One call's own state, for the thing a deadline is allowed to do: take its input away.
 *
 * `withinDeadline` answers the refusal the deadline prepared, but the work it raced keeps running —
 * a CDP command queued behind a stalled renderer resolves the moment the page recovers. Without
 * this flag that resolution would carry on and dispatch the click or the text for a call the caller
 * was already told had timed out, and that the audit already recorded as `denied` (§7).
 */
export interface CallLifecycle {
  /** True once the deadline answered this call. Nothing it queued may run afterwards. */
  abandoned: boolean
}

/**
 * Runs one operation against a deadline, answering the refusal the deadline prepared rather than
 * waiting forever. The work itself is not abandoned here — a page load still finishes — and a
 * caller that needs the work stopped after the deadline marks its own `CallLifecycle` in the
 * `onTimeout` callback (`answer` below does exactly that).
 */
export async function withinDeadline<T>(
  work: Promise<T>,
  deadlineMs: number,
  onTimeout: () => T,
): Promise<T> {
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new TypeError(
      "browser service deadlineMs: must be a positive, finite number of milliseconds",
    )
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<T>((settle) => {
    timer = setTimeout(() => settle(onTimeout()), deadlineMs)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

const OPERATIONS: readonly BrowserOperation[] = [
  "navigate",
  "read_text",
  "click",
  "type",
  "snapshot",
  "click_ref",
  "type_ref",
  "attach_files",
  "agent",
]

function operationOf(value: unknown): BrowserOperation | undefined {
  return typeof value === "string" && OPERATIONS.includes(value as BrowserOperation)
    ? (value as BrowserOperation)
    : undefined
}

/** One command on the hosted page's automation channel, attaching lazily and only once. */
export async function send<T>(
  contents: WebContents,
  method: string,
  params?: Record<string, unknown>,
): Promise<T> {
  const session = contents.debugger
  if (!session.isAttached()) session.attach(CDP_VERSION)
  return (await session.sendCommand(method, params)) as T
}

/** The value a fixed read-only expression evaluated to, through CDP and by value. */
async function evaluate(contents: WebContents, expression: string): Promise<unknown> {
  const response = await send<{ result?: { value?: unknown } }>(contents, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: false,
    userGesture: true,
  })
  return response.result?.value
}

async function callOn(contents: WebContents, ref: number, source: string): Promise<unknown> {
  const { object } = await send<{ object: { objectId?: string } }>(contents, "DOM.resolveNode", {
    backendNodeId: ref,
  })
  const answer = await send<{ result?: { value?: unknown } }>(contents, "Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: source,
    returnByValue: true,
  })
  return answer.result?.value
}

interface FileChooser {
  readonly backendNodeId?: number
  readonly mode?: string
}

function nextFileChooser(contents: WebContents): {
  readonly opened: Promise<FileChooser | undefined>
  release(): void
} {
  let settle: (chooser: FileChooser | undefined) => void = () => {}
  const opened = new Promise<FileChooser | undefined>((resolve) => {
    settle = resolve
  })
  const listener = (_event: unknown, method: string, params: unknown): void => {
    if (method === "Page.fileChooserOpened") settle(params as FileChooser)
  }
  const timer = setTimeout(() => settle(undefined), FILE_CHOOSER_MS)
  contents.debugger.on("message", listener)
  return {
    opened,
    release() {
      clearTimeout(timer)
      contents.debugger.off("message", listener)
    },
  }
}

function readArgument(
  args: unknown,
  field: string,
  maxLength: number,
): { ok: true; value: string } | { ok: false; message: string } {
  if (!isRecord(args)) return { ok: false, message: "the call's arguments are not an object" }
  const value = args[field]
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, message: `arguments.${field} must be a non-empty string` }
  }
  if (value.length > maxLength) {
    return {
      ok: false,
      message: `arguments.${field} is longer than ${String(maxLength)} characters`,
    }
  }
  if (value.includes("\u0000")) {
    return { ok: false, message: `arguments.${field} must not contain a null character` }
  }
  return { ok: true, value }
}

const MAX_URL_LENGTH = 4_096
const MAX_SELECTOR_LENGTH = 512
const MAX_TEXT_LENGTH = 4_096

export function createBrowserService(options: BrowserServiceOptions): BrowserService {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new TypeError(
      "browser service deadlineMs: must be a positive, finite number of milliseconds",
    )
  }
  const log = options.onLog ?? (() => {})

  function notOpen(operation: BrowserOperation): BrowserOutcome {
    return refusal(
      operation,
      "browser_unavailable",
      `no browser is open: ${operation} needs the embedded browser to be open first`,
    )
  }

  /**
   * What a call that the deadline already answered must do next: nothing. Its input is dropped
   * rather than dispatched, so a page that recovers afterwards does not receive what the caller was
   * told had failed (R4-side-effects-after-timeout).
   */
  function abandonedOutcome(
    operation: BrowserOperation,
    call: CallLifecycle,
  ): BrowserOutcome | undefined {
    if (!call.abandoned) return undefined
    return refusal(
      operation,
      "timeout",
      `the deadline answered ${operation} before its input was dispatched, so the input was dropped`,
    )
  }

  function signInRefusal(operation: BrowserOperation): BrowserOutcome {
    return refusal(
      operation,
      "sign_in_open",
      `a sign-in or verification page is open: only the person may use it, so ${operation} did nothing`,
    )
  }

  /** The view's page, or the refusal that says why there is none to touch. */
  function livePage(
    host: BrowserHost,
    operation: BrowserOperation,
  ): { ok: true; contents: WebContents; url: string } | { ok: false; outcome: BrowserOutcome } {
    const contents = host.webContents
    if (contents === undefined) return { ok: false, outcome: notOpen(operation) }
    const rawUrl = contents.getURL()
    const url = recordedUrl(rawUrl)
    const blocked =
      host.checkDocument(rawUrl) ??
      (host.clientId === undefined ? undefined : checkNavigation(rawUrl, AGENT_ALLOWLIST))
    if (blocked !== undefined) {
      return {
        ok: false,
        outcome: refusal(
          operation,
          "document_not_allowed",
          `the current document is not in the browser allowlist: ${blocked.message}`,
          { url, ...(blocked.origin === undefined ? {} : { origin: blocked.origin }) },
        ),
      }
    }
    return { ok: true, contents, url }
  }

  async function navigate(
    host: BrowserHost,
    args: unknown,
    clientId: string | undefined,
  ): Promise<BrowserOutcome> {
    const url = readArgument(args, "url", MAX_URL_LENGTH)
    if (!url.ok) return refusal("navigate", "invalid_arguments", url.message)

    const outside = clientId === undefined ? undefined : checkNavigation(url.value, AGENT_ALLOWLIST)
    const opened =
      outside === undefined
        ? await host.open(url.value, clientId)
        : ({ ok: false, refusal: outside } as const)
    if (!opened.ok) {
      const code =
        opened.refusal.reason === "origin_not_allowed"
          ? "origin_not_allowed"
          : opened.refusal.reason === "invalid_url"
            ? "invalid_arguments"
            : "load_failed"
      return refusal("navigate", code, opened.refusal.message, {
        url: opened.refusal.url,
        ...(opened.refusal.origin === undefined ? {} : { origin: opened.refusal.origin }),
      })
    }
    if (host.signInOpen()) return signInRefusal("navigate")
    return { ok: true, result: { operation: "navigate", url: recordedUrl(opened.url) } }
  }

  async function readText(host: BrowserHost): Promise<BrowserOutcome> {
    const page = livePage(host, "read_text")
    if (!page.ok) return page.outcome

    const value = await evaluate(page.contents, PAGE_TEXT_EXPRESSION)
    if (value === SIGN_IN || host.signInOpen()) return signInRefusal("read_text")
    if (
      !isRecord(value) ||
      typeof value.text !== "string" ||
      typeof value.truncated !== "boolean"
    ) {
      return refusal("read_text", "input_failed", "the document produced no readable text", {
        url: page.url,
      })
    }
    return {
      ok: true,
      result: {
        operation: "read_text",
        url: page.url,
        text: value.text,
        truncated: value.truncated,
      },
    }
  }

  async function click(
    host: BrowserHost,
    args: unknown,
    call: CallLifecycle,
  ): Promise<BrowserOutcome> {
    const selector = readArgument(args, "selector", MAX_SELECTOR_LENGTH)
    if (!selector.ok) return refusal("click", "invalid_arguments", selector.message)

    const page = livePage(host, "click")
    if (!page.ok) return page.outcome

    const box = await evaluate(page.contents, boxExpression(selector.value))
    // The page has just answered the command the deadline was waiting on: if the deadline answered
    // first, this call is over and its click is dropped here.
    const stopped = abandonedOutcome("click", call)
    if (stopped !== undefined) return stopped
    if (box === SIGN_IN) return signInRefusal("click")
    if (!isRecord(box) || typeof box.x !== "number" || typeof box.y !== "number") {
      return refusal(
        "click",
        "element_not_found",
        `no element matched ${selector.value} in the current document`,
        { url: page.url, selector: selector.value },
      )
    }

    // A real click at the element's own coordinates, dispatched through the host's automation
    // channel: mouse moves, presses and releases, which is what a page's listeners expect. Each
    // step waits on the renderer, so each step checks first that the call is still the caller's.
    const point = { x: Math.round(box.x), y: Math.round(box.y) }
    const events = [
      { type: "mouseMoved", button: "none" },
      { type: "mousePressed", button: "left", clickCount: 1 },
      { type: "mouseReleased", button: "left", clickCount: 1 },
    ] as const
    for (const event of events) {
      const stopped = abandonedOutcome("click", call)
      if (stopped !== undefined) return stopped
      if (event.type !== "mouseReleased" && host.signInOpen()) return signInRefusal("click")
      await send(page.contents, "Input.dispatchMouseEvent", { ...event, ...point })
    }
    return { ok: true, result: { operation: "click", url: page.url } }
  }

  async function typeInto(
    host: BrowserHost,
    args: unknown,
    call: CallLifecycle,
  ): Promise<BrowserOutcome> {
    const selector = readArgument(args, "selector", MAX_SELECTOR_LENGTH)
    if (!selector.ok) return refusal("type", "invalid_arguments", selector.message)
    const text = readArgument(args, "text", MAX_TEXT_LENGTH)
    if (!text.ok) return refusal("type", "invalid_arguments", text.message)

    const page = livePage(host, "type")
    if (!page.ok) return page.outcome

    const focused = await evaluate(page.contents, focusExpression(selector.value))
    const stopped = abandonedOutcome("type", call)
    if (stopped !== undefined) return stopped
    if (focused === SIGN_IN || host.signInOpen()) return signInRefusal("type")
    if (focused !== true) {
      return refusal(
        "type",
        "element_not_found",
        `no focusable element matched ${selector.value} in the current document`,
        { url: page.url, selector: selector.value },
      )
    }
    // Real input through the same channel: the focused field receives the text as typing does.
    // The text is never echoed back — not in the answer, not in a refusal, not in the audit.
    const late = abandonedOutcome("type", call)
    if (late !== undefined) return late
    await send(page.contents, "Input.insertText", { text: text.value })
    return { ok: true, result: { operation: "type", url: page.url } }
  }

  async function snapshot(host: BrowserHost): Promise<BrowserOutcome> {
    const page = livePage(host, "snapshot")
    if (!page.ok) return page.outcome
    if (await evaluate(page.contents, SIGN_IN_CHECK)) return signInRefusal("snapshot")
    const { nodes } = await send<{ nodes: readonly AxNode[] }>(
      page.contents,
      "Accessibility.getFullAXTree",
    )
    const read = pageNodes(nodes, recordedUrl)
    const values = new Map<number, string>()
    for (const { ref, role } of read.nodes) {
      if (ref === undefined || !isTextField(role) || values.size >= MAX_FIELDS) continue
      const value = await callOn(page.contents, ref, FIELD_TEXT).catch(() => undefined)
      if (typeof value === "string") values.set(ref, value)
    }
    if (host.signInOpen()) return signInRefusal("snapshot")
    return {
      ok: true,
      result: {
        operation: "snapshot",
        url: page.url,
        nodes: withFieldValues(read.nodes, values),
        truncated: read.truncated,
      },
    }
  }

  async function locate(
    host: BrowserHost,
    operation: BrowserRefOperation,
    args: unknown,
  ): Promise<
    | { ok: true; contents: WebContents; url: string; ref: number }
    | { ok: false; outcome: BrowserOutcome }
  > {
    const no = (outcome: BrowserOutcome) => ({ ok: false, outcome }) as const
    if (!isRecord(args) || !Number.isSafeInteger(args.ref) || typeof args.name !== "string") {
      return no(refusal(operation, "invalid_arguments", "the call names no element of a snapshot"))
    }
    const page = livePage(host, operation)
    if (!page.ok) return page
    if (await evaluate(page.contents, SIGN_IN_CHECK)) return no(signInRefusal(operation))
    const ref = args.ref as number
    const current = await send<{ nodes: readonly AxNode[] }>(
      page.contents,
      "Accessibility.getPartialAXTree",
      { backendNodeId: ref, fetchRelatives: false },
    ).catch(() => undefined)
    const node = current?.nodes.find((candidate) => candidate.backendDOMNodeId === ref)
    if (node === undefined || axText(node.name) !== args.name) {
      return no(
        refusal(
          operation,
          "element_not_found",
          "the element changed or is gone: take a new snapshot",
          { url: page.url },
        ),
      )
    }
    return { ok: true, contents: page.contents, url: page.url, ref }
  }

  async function pressAt(
    host: BrowserHost,
    operation: BrowserRefOperation,
    target: { readonly contents: WebContents; readonly url: string; readonly ref: number },
    call: CallLifecycle,
  ): Promise<BrowserOutcome | undefined> {
    const point = await callOn(target.contents, target.ref, POINT_AT)
    if (!isRecord(point) || typeof point.x !== "number" || typeof point.y !== "number") {
      return refusal(operation, "element_not_found", "the element has no place on the page")
    }
    if (point.reachable !== true) {
      return refusal(
        operation,
        "element_not_found",
        "another element covers it, so nothing was clicked",
        { url: target.url },
      )
    }
    const stopped = abandonedOutcome(operation, call)
    if (stopped !== undefined) return stopped
    if (host.signInOpen()) return signInRefusal(operation)
    const at = { x: Math.round(point.x), y: Math.round(point.y) }
    await send(target.contents, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      button: "none",
      ...at,
    })
    const late = abandonedOutcome(operation, call)
    if (late !== undefined) return late
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send(target.contents, "Input.dispatchMouseEvent", {
        type,
        button: "left",
        clickCount: 1,
        ...at,
      })
    }
    return undefined
  }

  async function clickRef(
    host: BrowserHost,
    args: unknown,
    call: CallLifecycle,
  ): Promise<BrowserOutcome> {
    const target = await locate(host, "click_ref", args)
    if (!target.ok) return target.outcome
    return (
      (await pressAt(host, "click_ref", target, call)) ?? {
        ok: true,
        result: { operation: "click_ref", url: target.url },
      }
    )
  }

  async function typeRef(
    host: BrowserHost,
    args: unknown,
    call: CallLifecycle,
  ): Promise<BrowserOutcome> {
    const text = readArgument(args, "text", MAX_TEXT_LENGTH)
    if (!text.ok) return refusal("type_ref", "invalid_arguments", text.message)
    const target = await locate(host, "type_ref", args)
    if (!target.ok) return target.outcome
    const focused = await callOn(target.contents, target.ref, FOCUS_FIELD)
    const stopped = abandonedOutcome("type_ref", call)
    if (stopped !== undefined) return stopped
    if (host.signInOpen()) return signInRefusal("type_ref")
    if (focused !== true) {
      return refusal("type_ref", "element_not_found", "the element does not take text", {
        url: target.url,
      })
    }
    if (KEYS_TEXT.test(text.value)) {
      for (const key of text.value) {
        const late = abandonedOutcome("type_ref", call)
        if (late !== undefined) return late
        await send(target.contents, "Input.dispatchKeyEvent", { type: "keyDown", key, text: key })
        await send(target.contents, "Input.dispatchKeyEvent", { type: "keyUp", key })
      }
    } else {
      await send(target.contents, "Input.insertText", { text: text.value })
    }
    return { ok: true, result: { operation: "type_ref", url: target.url } }
  }

  async function attachFiles(
    host: BrowserHost,
    args: unknown,
    call: CallLifecycle,
    clientId: string | undefined,
  ): Promise<BrowserOutcome> {
    const operation = "attach_files"
    if (
      clientId === undefined ||
      !isRecord(args) ||
      typeof args.pieceId !== "string" ||
      typeof args.revision !== "number"
    ) {
      return refusal(operation, "invalid_arguments", "the call names no piece of a client")
    }
    const { pieceId, revision } = args
    const files = (await options.pieceFiles?.(clientId, { pieceId, revision })) ?? []
    if (files.length === 0) {
      return refusal(operation, "files_not_available", "the files of the piece are not available")
    }
    const target = await locate(host, operation, args)
    if (!target.ok) return target.outcome
    const { contents, url } = target

    await send(contents, "Page.enable")
    await send(contents, "Page.setInterceptFileChooserDialog", { enabled: true })
    const chooser = nextFileChooser(contents)
    try {
      const refused = await pressAt(host, operation, target, call)
      if (refused !== undefined) return refused
      const opened = await chooser.opened
      const stopped = abandonedOutcome(operation, call)
      if (stopped !== undefined) return stopped
      if (opened?.backendNodeId === undefined) {
        return refusal(operation, "element_not_found", "the element does not ask for files", {
          url,
        })
      }
      if (files.length > 1 && opened.mode !== "selectMultiple") {
        return refusal(operation, "input_failed", "the page takes only one file here", { url })
      }
      const blocked = livePage(host, operation)
      if (!blocked.ok) return blocked.outcome
      await send(contents, "DOM.setFileInputFiles", {
        files,
        backendNodeId: opened.backendNodeId,
      })
      return { ok: true, result: { operation, url } }
    } finally {
      chooser.release()
      await send(contents, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(
        () => undefined,
      )
    }
  }

  async function serve(
    operation: BrowserOperation,
    args: unknown,
    call: CallLifecycle,
    clientId: string | undefined,
  ): Promise<BrowserOutcome> {
    const host = options.host()
    if (host === undefined) {
      return refusal(
        operation,
        "browser_unavailable",
        "no browser is hosted: the application window is not open",
      )
    }
    if (operation === "agent") {
      if (options.agent === undefined) return notOpen(operation)
      try {
        return await options.agent.run(args, clientId, call)
      } catch (error) {
        return refusal(
          operation,
          "input_failed",
          `the surface could not do it: ${messageOf(error)}`,
        )
      }
    }
    if (host.webContents !== undefined && host.clientId !== clientId) {
      return refusal(
        operation,
        "browser_unavailable",
        "the open browser belongs to another client's conversation",
      )
    }
    try {
      if (host.signInOpen()) return signInRefusal(operation)
      switch (operation) {
        case "navigate":
          return await navigate(host, args, clientId)
        case "read_text":
          return await readText(host)
        case "click":
          return await click(host, args, call)
        case "type":
          return await typeInto(host, args, call)
        case "snapshot":
          return await snapshot(host)
        case "click_ref":
          return await clickRef(host, args, call)
        case "type_ref":
          return await typeRef(host, args, call)
        case "attach_files":
          return await attachFiles(host, args, call, clientId)
      }
    } catch (error) {
      return refusal(operation, "input_failed", `the surface could not do it: ${messageOf(error)}`)
    }
  }

  function answer(
    operation: BrowserOperation,
    args: unknown,
    clientId: string | undefined,
  ): Promise<BrowserOutcome> {
    const call: CallLifecycle = { abandoned: false }
    return withinDeadline(serve(operation, args, call, clientId), deadlineMs, () => {
      // The answer is the deadline's; whatever the page still holds for this call is no longer the
      // caller's, so it must not reach the document.
      call.abandoned = true
      return refusal(
        operation,
        "timeout",
        `the browser did not finish ${operation} within ${String(deadlineMs)}ms`,
      )
    })
  }

  function post(message: MainMessage): void {
    try {
      options.post(message)
    } catch (error) {
      log(`browser service: the answer could not be sent to the backend (${messageOf(error)})`)
    }
  }

  return {
    deadlineMs,

    async handle(message: unknown): Promise<void> {
      if (!isRecord(message) || message.type !== "browser.call") return

      const id = message.id
      if (typeof id !== "string" || id.length === 0 || id.length > 128) {
        log("browser service: a call arrived without a usable id and could not be answered")
        return
      }

      const operation = operationOf(message.operation)
      if (operation === undefined) {
        log(`browser service: ${String(message.operation)} is not one of the browser operations`)
        post({
          type: "browser.result",
          id,
          ok: false,
          refusal: {
            code: "invalid_arguments",
            operation: message.operation as BrowserOperation,
            message: `${String(message.operation)} is not one of the browser operations`,
          },
        })
        return
      }

      const { clientId } = message
      if (clientId !== undefined && !isClientId(clientId)) {
        post({
          type: "browser.result",
          id,
          ...refusal(operation, "invalid_arguments", "the call's client id is not valid"),
        })
        return
      }

      const call: BrowserCallMessage = {
        type: "browser.call",
        id,
        operation,
        arguments: message.arguments,
      }
      const outcome = await answer(call.operation, call.arguments, clientId)
      post({ type: "browser.result", id, ...outcome })
    },

    forward(event: BrowserEvent): void {
      const forwarded = forwardedEvent(event)
      if (forwarded === undefined) return
      const message: BrowserEventMessage = { type: "browser.event", event: forwarded }
      post(message)
    },
  }
}

/**
 * What the audit needs to know about one observation of the surface, or nothing.
 *
 * `opened` and `teardown_failed` are not §7 records: opening is followed by the first navigation,
 * which is one, and a failed teardown stays in the app's own log where an operator reads it.
 */
function forwardedEvent(event: BrowserEvent): BrowserChannelEvent | undefined {
  switch (event.type) {
    case "navigated":
      return { kind: "navigated", profile: event.profileId, url: event.url }
    case "refused":
      return {
        kind: "refused",
        profile: event.profileId,
        url: event.refusal.url,
        reason: event.refusal.reason,
        message: event.refusal.message,
        ...(event.refusal.origin === undefined ? {} : { origin: event.refusal.origin }),
      }
    case "closed":
      return { kind: "closed", profile: event.profileId }
    default:
      return undefined
  }
}
