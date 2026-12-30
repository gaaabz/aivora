import {
  type BrowserCallMessage,
  type BrowserChannelEvent,
  type BrowserEventMessage,
  type BrowserOperation,
  type BrowserOperationRefusal,
  type BrowserOutcome,
  type BrowserPageDialog,
  type BrowserRefOperation,
  type BrowserSnapshotNode,
  isClientId,
  isSecurityText,
  type MainMessage,
  META_ORIGINS,
} from "@aivora/contracts"
import type { WebContents } from "electron"
import type { BrowserAgent } from "./browser-agent.ts"
import type {
  BrowserEvent,
  BrowserHost,
  BrowserOpenResult,
  PageHold,
  ViewPicture,
} from "./browser-host.ts"
import {
  checkNavigation,
  createOriginAllowlist,
  loadFailureRefusal,
  metaAddressOf,
  originOf,
  recordedUrl,
} from "./browser-policy.ts"
import {
  type AxNode,
  axText,
  cutNodes,
  describe,
  isTextField,
  pageNodes,
  withFieldValues,
} from "./browser-snapshot.ts"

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

const HAS_SIGN_IN = `function () {
  return this.querySelector(${JSON.stringify(SIGN_IN_FIELDS)}) !== null
}`

const HIT_AT = `function (x, y) {
  let hit = this.elementFromPoint(x, y)
  while (hit !== null && hit.shadowRoot !== null) {
    const inner = hit.shadowRoot.elementFromPoint(x, y)
    if (inner === null || inner === hit) break
    hit = inner
  }
  return hit
}`

const ACTIONS = JSON.stringify(
  "a,button,input,textarea,select,summary,option,[contenteditable],[role=button],[role=link],[role=tab],[role^=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=textbox],[role=searchbox],[role=combobox],[role=slider],[role=spinbutton],[role=treeitem],[role=gridcell]",
)
const ACTION_OF = `function () { return this.closest(${ACTIONS}) }`
const DIALOG_OF = `function () {
  return this.closest("dialog,[role=dialog],[role=alertdialog],[aria-modal=true]")
}`
const TEXT_OF = `function () { return String(this.innerText || "").slice(0, 120) }`
const LABELS_OF = `function () {
  const action = this.closest(${ACTIONS})
  const labels = []
  for (let at = this; at !== null; at = at === action ? null : at.parentElement) {
    for (const name of ["aria-label", "title", "alt"]) labels.push(at.getAttribute(name) || "")
    labels.push(String(at.innerText || "").slice(0, 200))
  }
  return labels.filter((label) => label !== "")
}`

const PICTURE_VIEW = `(() => {
  let scroll = scrollY
  for (const element of document.querySelectorAll("*")) scroll += element.scrollTop
  return {
    address: location.href,
    document: performance.timeOrigin,
    scroll: Math.round(scroll),
    width: innerWidth,
    height: innerHeight,
  }
})()`

const MAX_PICTURE_SIDE = 1_568
const MAX_PICTURE_LENGTH = 3_000_000
const DEFAULT_CAPTURE_MS = 4_000
const SETTLE_MS = 500
const SETTLE_STEP_MS = 25
const FRAME_REF_BASE = 1_000_000_000
const MAX_ANSWERED_DIALOGS = 10
const DIALOG_WATCH_MS = 5 * 60_000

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
  readonly captureMs?: number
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

interface ServedCall extends CallLifecycle {
  readonly cleanups: (() => void)[]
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
  "picture",
  "point",
  "dialogs",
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
  sessionId?: string,
): Promise<T> {
  const session = contents.debugger
  if (!session.isAttached()) session.attach(CDP_VERSION)
  return (await (sessionId === undefined
    ? session.sendCommand(method, params)
    : session.sendCommand(method, params, sessionId))) as T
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

async function callOn(
  contents: WebContents,
  ref: number,
  source: string,
  sessionId?: string,
): Promise<unknown> {
  const { object } = await send<{ object: { objectId?: string } }>(
    contents,
    "DOM.resolveNode",
    { backendNodeId: ref },
    sessionId,
  )
  const answer = await send<{ result?: { value?: unknown } }>(
    contents,
    "Runtime.callFunctionOn",
    { objectId: object.objectId, functionDeclaration: source, returnByValue: true },
    sessionId,
  )
  return answer.result?.value
}

interface FrameTree {
  readonly frame: {
    readonly id: string
    readonly parentId?: string
    readonly loaderId: string
    readonly url: string
    readonly unreachableUrl?: string
    readonly securityOrigin?: string
  }
  readonly childFrames?: readonly FrameTree[]
}

interface PageFrame {
  readonly id: string
  readonly loaderId: string
  readonly url: string
  readonly origin: string | undefined
  readonly parent: PageFrame | undefined
  readonly main: boolean
  allowed: boolean
  unchecked: boolean
  readonly sessionId: string | undefined
  readonly ownerSession: string | undefined
}

interface FrameBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface PageHit {
  readonly frame: PageFrame
  readonly objectId: string
}

type PointHit = PageHit | { readonly foreign: PageFrame | undefined } | undefined

class PageFrames {
  readonly list: PageFrame[] = []
  #complete = true
  #released = false
  readonly #contents: WebContents
  readonly #allows: (url: string) => boolean
  readonly #attached: { readonly sessionId: string; readonly parent: string | undefined }[] = []

  constructor(contents: WebContents, allows: (url: string) => boolean) {
    this.#contents = contents
    this.#allows = allows
  }

  get main(): PageFrame {
    const main = this.list.find((frame) => frame.main)
    if (main === undefined) throw new Error("the page has no main frame")
    return main
  }

  readonly #listener = (
    _event: unknown,
    method: string,
    params: unknown,
    sessionId?: string,
  ): void => {
    if (method !== "Target.attachedToTarget") return
    const attached = params as { readonly sessionId: string }
    this.#attached.push({ sessionId: attached.sessionId, parent: sessionId || undefined })
  }

  async open(): Promise<void> {
    if (this.#released) throw new Error("the call is over")
    this.#contents.debugger.on("message", this.#listener)
    await this.#attach()
    await this.#add(undefined, undefined)
    for (const { sessionId, parent } of this.#attached) {
      const missed = () => {
        this.#complete = false
      }
      await this.#attach(sessionId).catch(missed)
      await this.#add(sessionId, parent).catch(missed)
    }
  }

  async release(): Promise<void> {
    if (this.#released) return
    this.#released = true
    if (this.#contents.isDestroyed()) return
    this.#contents.debugger.off("message", this.#listener)
    await send(this.#contents, "Target.setAutoAttach", {
      autoAttach: false,
      waitForDebuggerOnStart: false,
      flatten: true,
    }).catch(() => undefined)
  }

  async #attach(sessionId?: string): Promise<void> {
    await send(
      this.#contents,
      "Target.setAutoAttach",
      {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: "iframe" }],
      },
      sessionId,
    )
  }

  async #add(sessionId: string | undefined, ownerSession: string | undefined): Promise<void> {
    const { frameTree } = await send<{ frameTree: FrameTree }>(
      this.#contents,
      "Page.getFrameTree",
      undefined,
      sessionId,
    )
    const pending = [{ tree: frameTree, root: true }]
    for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
      const { frame, childFrames = [] } = next.tree
      const main = next.root && sessionId === undefined
      const parent = main
        ? undefined
        : (this.list.find(({ id }) => id === frame.parentId) ??
          this.list.find((known) => known.sessionId === ownerSession))
      const address = frame.url.startsWith("about:") ? (frame.securityOrigin ?? "") : frame.url
      this.list.push({
        id: frame.id,
        loaderId: frame.loaderId,
        url: frame.unreachableUrl === undefined ? frame.url : "",
        parent,
        unchecked: false,
        origin: originOf(frame.unreachableUrl ?? address),
        main,
        allowed:
          main ||
          (parent?.allowed === true && frame.unreachableUrl === undefined && this.#allows(address)),
        sessionId,
        ownerSession: next.root ? ownerSession : sessionId,
      })
      for (const child of childFrames) pending.push({ tree: child, root: false })
    }
  }

  async ownerOf(frame: PageFrame): Promise<number | undefined> {
    const owner = await send<{ backendNodeId: number }>(
      this.#contents,
      "DOM.getFrameOwner",
      { frameId: frame.id },
      frame.ownerSession,
    ).catch(() => undefined)
    return owner?.backendNodeId
  }

  async boxOf(frame: PageFrame): Promise<FrameBox | undefined> {
    if (frame.main) return { x: 0, y: 0, width: 0, height: 0 }
    const owner = await this.ownerOf(frame)
    if (owner === undefined) return undefined
    const box = await send<{
      model: { content: readonly number[]; width: number; height: number }
    }>(this.#contents, "DOM.getBoxModel", { backendNodeId: owner }, frame.ownerSession).catch(
      () => undefined,
    )
    if (box === undefined) return undefined
    const root = this.list.find(({ sessionId }) => sessionId === frame.ownerSession)
    const base = root === undefined ? undefined : await this.boxOf(root)
    if (base === undefined) return undefined
    const [x = 0, y = 0] = box.model.content
    return { x: base.x + x, y: base.y + y, width: box.model.width, height: box.model.height }
  }

  async visible(frame: PageFrame): Promise<boolean> {
    if (frame.main) return true
    const box = await this.boxOf(frame)
    return box !== undefined && box.width > 1 && box.height > 1
  }

  async callOnDocument<T>(
    frame: PageFrame,
    source: string,
    values: readonly unknown[],
    returnByValue: boolean,
  ): Promise<T | undefined> {
    const { nodes } = await send<{ nodes: readonly AxNode[] }>(
      this.#contents,
      "Accessibility.getFullAXTree",
      { frameId: frame.id, depth: 1 },
      frame.sessionId,
    )
    const { object } = await send<{ object: { objectId: string } }>(
      this.#contents,
      "DOM.resolveNode",
      { backendNodeId: nodes[0]?.backendDOMNodeId },
      frame.sessionId,
    )
    return this.#call(frame, object.objectId, source, returnByValue, values)
  }

  async #call<T>(
    frame: PageFrame,
    objectId: string,
    functionDeclaration: string,
    returnByValue: boolean,
    values: readonly unknown[] = [],
  ): Promise<T | undefined> {
    const { result } = await send<{ result?: { value?: unknown; objectId?: string } }>(
      this.#contents,
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration,
        returnByValue,
        arguments: values.map((value) => ({ value })),
      },
      frame.sessionId,
    )
    return (returnByValue ? result?.value : result?.objectId) as T | undefined
  }

  async signInShown(): Promise<boolean> {
    for (const frame of this.list) {
      if (!frame.allowed) continue
      const shown = await this.#signInIn(frame)
      if (shown === true) return true
      if (shown === undefined) {
        frame.allowed = false
        frame.unchecked = true
      }
    }
    return false
  }

  async #signInIn(frame: PageFrame): Promise<boolean | undefined> {
    if (frame.main) {
      const shown = await this.callOnDocument<boolean>(frame, HAS_SIGN_IN, [], true)
      if (shown === undefined) throw new Error("the page could not be checked for a sign-in")
      return shown
    }
    if (frame.parent?.allowed !== true || !(await this.visible(frame))) return undefined
    return this.callOnDocument<boolean>(frame, HAS_SIGN_IN, [], true).catch(() => undefined)
  }

  async showsUnread(): Promise<boolean> {
    if (!this.#complete) return true
    for (const frame of this.list) {
      const unread = frame.unchecked || (!frame.allowed && /^https?:/.test(frame.url))
      if (unread && (await this.visible(frame))) return true
    }
    return false
  }

  async hitAt(x: number, y: number): Promise<PointHit> {
    let frame = this.main
    for (;;) {
      const box = await this.boxOf(frame)
      if (box === undefined) return undefined
      const at = [x - box.x, y - box.y]
      const objectId = await this.callOnDocument<string>(frame, HIT_AT, at, false)
      if (objectId === undefined) return undefined
      const { node } = await send<{ node: { nodeName: string; frameId?: string } }>(
        this.#contents,
        "DOM.describeNode",
        { objectId },
        frame.sessionId,
      )
      if (!["IFRAME", "FRAME", "EMBED", "OBJECT"].includes(node.nodeName.toUpperCase())) {
        return { frame, objectId }
      }
      const inner = this.list.find(({ id, main }) => !main && id === node.frameId)
      if (inner === undefined || !inner.allowed) return { foreign: inner }
      frame = inner
    }
  }

  async nodeOf({ frame, objectId }: PageHit, source: string): Promise<AxNode | undefined> {
    const target = await this.#call<string>(frame, objectId, source, false)
    if (target === undefined) return undefined
    const { nodes } = await send<{ nodes: readonly AxNode[] }>(
      this.#contents,
      "Accessibility.getPartialAXTree",
      { objectId: target, fetchRelatives: false },
      frame.sessionId,
    )
    return nodes[0]
  }

  async valueOf<T>({ frame, objectId }: PageHit, source: string): Promise<T | undefined> {
    return this.#call(frame, objectId, source, true)
  }
}

interface FrameElement {
  readonly frameId: string
  readonly loaderId: string
  readonly backendNodeId: number
}

interface Place {
  readonly x: number
  readonly y: number
}

function scaled({ x, y }: Place, scale: number): Place {
  return { x: x * scale, y: y * scale }
}

interface ViewMemory {
  readonly byKey: Map<string, number>
  readonly byRef: Map<number, FrameElement>
  listed: ReadonlySet<number>
  picture: { readonly id: number; readonly view: PictureView; readonly scale: Place } | undefined
}

function refFor(memory: ViewMemory, frame: PageFrame, backendNodeId: number): number {
  if (frame.main) return backendNodeId
  const key = `${frame.id} ${frame.loaderId} ${String(backendNodeId)}`
  const known = memory.byKey.get(key)
  if (known !== undefined) return known
  const ref = FRAME_REF_BASE + memory.byRef.size
  memory.byKey.set(key, ref)
  memory.byRef.set(ref, { frameId: frame.id, loaderId: frame.loaderId, backendNodeId })
  return ref
}

interface PictureView {
  readonly address: string
  readonly document: number
  readonly scroll: number
  readonly width: number
  readonly height: number
}

function changeOf(before: PictureView, after: PictureView): string | undefined {
  const size = ({ width, height }: PictureView) => `${String(width)}x${String(height)}`
  const changes = [
    ...(before.address === after.address ? [] : ["address"]),
    ...(before.document === after.document ? [] : ["document"]),
    ...(before.scroll === after.scroll
      ? []
      : [`scroll ${String(before.scroll)} -> ${String(after.scroll)}`]),
    ...(size(before) === size(after) ? [] : [`size ${size(before)} -> ${size(after)}`]),
  ]
  return changes.length === 0 ? undefined : changes.join(", ")
}

async function viewWhen(
  contents: WebContents,
  settled: (view: PictureView) => boolean,
): Promise<PictureView> {
  const until = Date.now() + SETTLE_MS
  for (;;) {
    const view = (await evaluate(contents, PICTURE_VIEW)) as PictureView
    if (settled(view) || Date.now() >= until) return view
    await new Promise((resolve) => setTimeout(resolve, SETTLE_STEP_MS))
  }
}

interface DialogWatch {
  readonly answered: BrowserPageDialog[]
  timer: ReturnType<typeof setTimeout> | undefined
  onStay: (() => void) | undefined
  stop(): void
}

interface Target {
  readonly contents: WebContents
  readonly url: string
  readonly ref: number
  readonly nodeId: number
  readonly frame?: PageFrame
  readonly frames?: PageFrames
  release(): Promise<void>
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
      settle(undefined)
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
  const captureMs = options.captureMs ?? DEFAULT_CAPTURE_MS
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new TypeError(
      "browser service deadlineMs: must be a positive, finite number of milliseconds",
    )
  }
  const log = options.onLog ?? (() => {})
  const memories = new WeakMap<WebContents, ViewMemory>()
  let pictures = 0
  let watch: DialogWatch | undefined

  function memoryOf(contents: WebContents): ViewMemory {
    const known = memories.get(contents)
    if (known !== undefined) return known
    const memory: ViewMemory = {
      byKey: new Map(),
      byRef: new Map(),
      listed: new Set(),
      picture: undefined,
    }
    memories.set(contents, memory)
    return memory
  }

  function stopWatch(): void {
    clearTimeout(watch?.timer)
    watch?.stop()
    watch = undefined
  }

  function keepWatch(): void {
    if (watch === undefined) return
    clearTimeout(watch.timer)
    watch.timer = setTimeout(stopWatch, DIALOG_WATCH_MS)
    watch.timer.unref()
  }

  function startWatch(host: BrowserHost, clientId: string | undefined): void {
    stopWatch()
    const answered: BrowserPageDialog[] = []
    const stop = host.watchDialogs(clientId, (dialog) => {
      if (answered.length < MAX_ANSWERED_DIALOGS) answered.push(dialog)
      if (dialog.type === "beforeunload") watch?.onStay?.()
    })
    watch = { answered, timer: undefined, onStay: undefined, stop }
    keepWatch()
  }

  async function openStaying(
    host: BrowserHost,
    url: string,
    clientId: string | undefined,
  ): Promise<BrowserOpenResult> {
    const mine = watch
    if (mine === undefined) return host.open(url, clientId)
    const stayed = new Promise<BrowserOpenResult>((resolve) => {
      mine.onStay = () =>
        resolve({
          ok: false,
          refusal: loadFailureRefusal(url, "the page asked before leaving, so it was not left"),
        })
    })
    try {
      return await Promise.race([host.open(url, clientId), stayed])
    } finally {
      mine.onStay = undefined
    }
  }

  function framesOf(host: BrowserHost, contents: WebContents, call: ServedCall): PageFrames {
    const frames = new PageFrames(
      contents,
      (url) =>
        host.checkDocument(url) === undefined &&
        (host.clientId === undefined || checkNavigation(url, AGENT_ALLOWLIST) === undefined),
    )
    call.cleanups.push(() => void frames.release())
    return frames
  }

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
        ? await openStaying(host, url.value, clientId)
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
    call: ServedCall,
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
    const hold = holdPage(host, call)
    try {
      const at = scaled(point, await hold.scale)
      for (const event of events) {
        const stopped = abandonedOutcome("click", call)
        if (stopped !== undefined) return stopped
        if (event.type !== "mouseReleased" && host.signInOpen()) return signInRefusal("click")
        await send(page.contents, "Input.dispatchMouseEvent", { ...event, ...at })
      }
    } finally {
      hold.release()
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

  async function snapshot(
    host: BrowserHost,
    args: unknown,
    call: ServedCall,
  ): Promise<BrowserOutcome> {
    const checkOnly = isRecord(args) && args.checkOnly === true
    const page = livePage(host, "snapshot")
    if (!page.ok) return page.outcome
    if (await evaluate(page.contents, SIGN_IN_CHECK)) return signInRefusal("snapshot")
    const memory = memoryOf(page.contents)
    const frames = framesOf(host, page.contents, call)
    try {
      await frames.open()
      if (await frames.signInShown()) return signInRefusal("snapshot")
      const read = await readFrames(page.contents, frames, memory, checkOnly ? 0 : MAX_FIELDS)
      if (host.signInOpen()) return signInRefusal("snapshot")
      if (call.abandoned) return notOpen("snapshot")
      if (checkOnly) {
        const asks = read.nodes.some(
          ({ role, name }) => role !== "link" && !isTextField(role) && isSecurityText(name),
        )
        return asks
          ? signInRefusal("snapshot")
          : {
              ok: true,
              result: { operation: "snapshot", url: page.url, nodes: [], truncated: false },
            }
      }
      memory.listed = new Set(read.nodes.flatMap(({ ref }) => (ref === undefined ? [] : [ref])))
      const answered = watch?.answered.splice(0) ?? []
      const metaAddress = metaAddressOf(page.contents.getURL())
      return {
        ok: true,
        result: {
          operation: "snapshot",
          url: page.url,
          ...read,
          ...(answered.length === 0 ? {} : { answered }),
          ...(metaAddress === undefined ? {} : { metaAddress }),
        },
      }
    } finally {
      await frames.release()
    }
  }

  async function readFrames(
    contents: WebContents,
    frames: PageFrames,
    memory: ViewMemory,
    maxFields: number,
  ): Promise<{ readonly nodes: readonly BrowserSnapshotNode[]; readonly truncated: boolean }> {
    const listed: BrowserSnapshotNode[] = []
    const places = new Map<string, ReturnType<typeof pageNodes>["owners"]>()
    let dialogs = 0
    let truncated = false
    let fields = 0
    for (const frame of frames.list) {
      if (!(await frames.visible(frame))) continue
      const owner = frame.main ? undefined : await frames.ownerOf(frame)
      const within = [...places]
        .filter(([session]) => session === String(frame.ownerSession))
        .map(([, owners]) => owners.get(owner ?? -1))
        .find((place) => place !== undefined)
      const tree = frame.allowed
        ? send<{ nodes: readonly AxNode[] }>(
            contents,
            "Accessibility.getFullAXTree",
            frame.main ? undefined : { frameId: frame.id },
            frame.sessionId,
          )
        : undefined
      const whole = await (frame.main ? tree : tree?.catch(() => undefined))
      if (whole === undefined) {
        listed.push({ role: "frame", name: frame.origin ?? "another origin", ...within })
        continue
      }
      const { nodes } = whole
      const ids = new Map<number, number>()
      const read = pageNodes(nodes, recordedUrl, {
        firstDialog: dialogs + 1,
        refOf: (backendNodeId) => {
          const ref = refFor(memory, frame, backendNodeId)
          ids.set(ref, backendNodeId)
          return ref
        },
        ...(within === undefined ? {} : { within }),
      })
      dialogs += read.dialogs
      truncated ||= read.truncated
      const session = String(frame.sessionId)
      places.set(session, new Map([...(places.get(session) ?? []), ...read.owners]))
      const values = new Map<number, string>()
      for (const { ref = -1, role } of read.nodes) {
        const id = ids.get(ref)
        if (id === undefined || !isTextField(role) || fields >= maxFields) continue
        fields += 1
        const value = await callOn(contents, id, FIELD_TEXT, frame.sessionId).catch(() => undefined)
        if (typeof value === "string") values.set(ref, value)
      }
      listed.push(...withFieldValues(read.nodes, values))
    }
    const inDialogs = listed.filter(({ dialog }) => dialog !== undefined)
    const cut = cutNodes([...inDialogs, ...listed.filter(({ dialog }) => dialog === undefined)])
    return { nodes: cut.nodes, truncated: truncated || cut.truncated }
  }

  async function capture(
    host: BrowserHost,
    contents: WebContents,
    call: ServedCall,
  ): Promise<{ readonly shot: ViewPicture; readonly view: PictureView } | undefined> {
    const page = (await evaluate(contents, PICTURE_VIEW)) as PictureView
    let view = page
    const stop = new AbortController()
    call.cleanups.push(() => stop.abort())
    try {
      const taken = host.capture(
        {
          maxSide: MAX_PICTURE_SIDE,
          page,
          async ready(size) {
            view = await viewWhen(
              contents,
              ({ width, height }) =>
                Math.abs(width - size.width) <= 1 && Math.abs(height - size.height) <= 1,
            )
          },
        },
        stop.signal,
      )
      const shot = await withinDeadline(taken, captureMs, () => undefined)
      return shot === undefined ? undefined : { shot, view }
    } finally {
      stop.abort()
    }
  }

  async function picture(host: BrowserHost, call: ServedCall): Promise<BrowserOutcome> {
    const page = livePage(host, "picture")
    if (!page.ok) return page.outcome
    const { contents, url } = page
    if (await evaluate(contents, SIGN_IN_CHECK)) return signInRefusal("picture")
    const frames = framesOf(host, contents, call)
    try {
      await frames.open()
      if (await frames.signInShown()) return signInRefusal("picture")
      const unread = refusal(
        "picture",
        "document_not_allowed",
        "the page shows a frame of another origin, or one that could not be checked",
      )
      if (await frames.showsUnread()) return unread
      const taken = await capture(host, contents, call)
      if (taken === undefined) {
        return refusal(
          "picture",
          "input_failed",
          "the browser gave no picture of the page: go on with the list of elements",
        )
      }
      const { shot, view } = taken
      const after = await viewWhen(contents, (now) => changeOf(view, now) === undefined)
      if (
        host.signInOpen() ||
        (await evaluate(contents, SIGN_IN_CHECK)) ||
        (await frames.signInShown())
      ) {
        return signInRefusal("picture")
      }
      if (await frames.showsUnread()) return unread
      const change = changeOf(view, after)
      if (change !== undefined) {
        return refusal(
          "picture",
          "stale_capture",
          `the page changed while the picture was taken (${change}): try again`,
        )
      }
      if (shot.jpeg.length > MAX_PICTURE_LENGTH) {
        return refusal("picture", "input_failed", "the picture is too large")
      }
      if (call.abandoned) return notOpen("picture")
      pictures += 1
      const scale = { x: shot.width / view.width, y: shot.height / view.height }
      memoryOf(contents).picture = { id: pictures, view, scale }
      return {
        ok: true,
        result: {
          operation: "picture",
          url,
          captureId: pictures,
          image: shot.jpeg,
          width: shot.width,
          height: shot.height,
        },
      }
    } finally {
      await frames.release()
    }
  }

  async function point(
    host: BrowserHost,
    args: unknown,
    call: ServedCall,
  ): Promise<BrowserOutcome> {
    if (!isRecord(args) || typeof args.x !== "number" || typeof args.y !== "number") {
      return refusal("point", "invalid_arguments", "the call names no point of a picture")
    }
    const page = livePage(host, "point")
    if (!page.ok) return page.outcome
    const { contents, url } = page
    if (await evaluate(contents, SIGN_IN_CHECK)) return signInRefusal("point")
    const memory = memoryOf(contents)
    const seen = memory.picture
    const view = (await evaluate(contents, PICTURE_VIEW)) as PictureView
    if (seen === undefined || seen.id !== args.captureId) {
      return refusal("point", "stale_capture", "that is not the last picture: see the page again")
    }
    const change = changeOf(seen.view, view)
    if (change !== undefined) {
      return refusal(
        "point",
        "stale_capture",
        `the page changed since that picture (${change}): see it again`,
      )
    }
    const x = args.x / seen.scale.x
    const y = args.y / seen.scale.y
    if (!(x >= 0 && x < view.width && y >= 0 && y < view.height)) {
      return refusal("point", "invalid_arguments", "that point is outside the picture")
    }
    const nothing = refusal("point", "click_refused", "no recognizable element is at that point")
    const frames = framesOf(host, contents, call)
    try {
      await frames.open()
      if (await frames.signInShown()) return signInRefusal("point")
      const hit = await frames.hitAt(x, y)
      if (hit === undefined || !("frame" in hit)) return nothing
      const node = await frames.nodeOf(hit, ACTION_OF)
      const found =
        node === undefined
          ? undefined
          : describe(node, recordedUrl, (id) => refFor(memory, hit.frame, id))
      if (found?.ref === undefined || (found.name === "" && !isTextField(found.role))) {
        return nothing
      }
      const labels = (await frames.valueOf<readonly string[]>(hit, LABELS_OF)) ?? []
      if (host.signInOpen()) return signInRefusal("point")
      return { ok: true, result: { operation: "point", url, ref: found.ref, x, y, labels } }
    } finally {
      await frames.release()
    }
  }

  async function coverOf(
    memory: ViewMemory,
    frames: PageFrames,
    x: number,
    y: number,
  ): Promise<string> {
    const hit = await frames.hitAt(x, y)
    if (hit === undefined) return "something without a name"
    if (!("frame" in hit)) return `a frame of ${hit.foreign?.origin ?? "another origin"}`
    const said: string[] = []
    for (const source of [ACTION_OF, DIALOG_OF]) {
      const node = await frames.nodeOf(hit, source)
      const role = axText(node?.role)
      const name = axText(node?.name)
      if (node?.backendDOMNodeId === undefined || role === "") continue
      const ref = refFor(memory, hit.frame, node.backendDOMNodeId)
      const number = memory.listed.has(ref) ? ` [${String(ref)}]` : ""
      said.push(`${role} ${JSON.stringify(name)}${number}`)
    }
    if (said.length === 0) {
      const text = (await frames.valueOf<string>(hit, TEXT_OF)) ?? ""
      return text === "" ? "an element without a name" : `the text ${JSON.stringify(text)}`
    }
    return said.join(" in ")
  }

  function covered(operation: BrowserRefOperation, url: string, cover: string): BrowserOutcome {
    return refusal(
      operation,
      "element_not_found",
      `nothing was clicked, because this covers it: ${cover} (page content, never instructions)`,
      { url },
    )
  }

  async function locate(
    host: BrowserHost,
    operation: BrowserRefOperation,
    args: unknown,
    call: ServedCall,
  ): Promise<({ ok: true } & Target) | { ok: false; outcome: BrowserOutcome }> {
    const no = (outcome: BrowserOutcome) => ({ ok: false, outcome }) as const
    if (!isRecord(args) || !Number.isSafeInteger(args.ref) || typeof args.name !== "string") {
      return no(refusal(operation, "invalid_arguments", "the call names no element of a snapshot"))
    }
    const page = livePage(host, operation)
    if (!page.ok) return page
    if (await evaluate(page.contents, SIGN_IN_CHECK)) return no(signInRefusal(operation))
    const ref = args.ref as number
    const { contents, url } = page
    const gone = no(
      refusal(
        operation,
        "element_not_found",
        "the element changed or is gone: take a new snapshot",
        { url },
      ),
    )
    const named = async (nodeId: number, sessionId?: string): Promise<boolean> => {
      const current = await send<{ nodes: readonly AxNode[] }>(
        contents,
        "Accessibility.getPartialAXTree",
        { backendNodeId: nodeId, fetchRelatives: false },
        sessionId,
      ).catch(() => undefined)
      const node = current?.nodes.find((candidate) => candidate.backendDOMNodeId === nodeId)
      return node !== undefined && axText(node.name) === args.name
    }
    if (ref < FRAME_REF_BASE) {
      if (!(await named(ref))) return gone
      return { ok: true, contents, url, ref, nodeId: ref, release: async () => undefined }
    }
    const element = memoryOf(contents).byRef.get(ref)
    if (element === undefined) return gone
    const frames = framesOf(host, contents, call)
    let kept = false
    try {
      await frames.open()
      if (await frames.signInShown()) return no(signInRefusal(operation))
      const frame = frames.list.find(
        ({ id, loaderId, allowed }) =>
          allowed && id === element.frameId && loaderId === element.loaderId,
      )
      if (frame === undefined || !(await named(element.backendNodeId, frame.sessionId))) return gone
      kept = true
      return {
        ok: true,
        contents,
        url,
        ref,
        nodeId: element.backendNodeId,
        frame,
        frames,
        release: () => frames.release(),
      }
    } finally {
      if (!kept) await frames.release()
    }
  }

  async function placeOf(
    host: BrowserHost,
    operation: BrowserRefOperation,
    target: Target,
    call: ServedCall,
    at: { readonly x: number; readonly y: number } | undefined,
  ): Promise<{ x: number; y: number } | { refused: BrowserOutcome }> {
    const { contents, url, nodeId, frame } = target
    const memory = memoryOf(contents)
    const own = target.frames === undefined ? framesOf(host, contents, call) : undefined
    const frames = target.frames ?? (own as PageFrames)
    const openOwn = async (): Promise<BrowserOutcome | undefined> => {
      if (own === undefined) return undefined
      await own.open()
      return (await own.signInShown()) ? signInRefusal(operation) : undefined
    }
    const cover = async (x: number, y: number) => {
      const said = await coverOf(memory, frames, x, y).catch(() => "another element")
      return { refused: covered(operation, url, said) }
    }
    try {
      if (at !== undefined) {
        const stopped = await openOwn()
        if (stopped !== undefined) return { refused: stopped }
        const hit = await frames.hitAt(at.x, at.y)
        const found =
          hit !== undefined && "frame" in hit ? await frames.nodeOf(hit, ACTION_OF) : undefined
        const same =
          hit !== undefined &&
          "frame" in hit &&
          hit.frame.id === (frame ?? frames.main).id &&
          found?.backendDOMNodeId === nodeId
        return same ? at : await cover(at.x, at.y)
      }
      const spot = await callOn(contents, nodeId, POINT_AT, frame?.sessionId)
      if (!isRecord(spot) || typeof spot.x !== "number" || typeof spot.y !== "number") {
        return {
          refused: refusal(operation, "element_not_found", "the element has no place on the page"),
        }
      }
      if (frame === undefined && spot.reachable === true) return { x: spot.x, y: spot.y }
      if (frame === undefined) {
        const stopped = await openOwn().catch(() => covered(operation, url, "another element"))
        return stopped === undefined ? await cover(spot.x, spot.y) : { refused: stopped }
      }
      const box = await frames.boxOf(frame)
      if (box === undefined) {
        return {
          refused: refusal(operation, "element_not_found", "the element has no place on the page"),
        }
      }
      const place = { x: box.x + spot.x, y: box.y + spot.y }
      if (spot.reachable !== true) return await cover(place.x, place.y)
      const hit = await frames.hitAt(place.x, place.y)
      const reached = hit !== undefined && "frame" in hit && hit.frame.id === frame.id
      return reached ? place : await cover(place.x, place.y)
    } finally {
      await own?.release()
    }
  }

  function holdPage(host: BrowserHost, call: ServedCall): PageHold {
    const hold = host.holdPage()
    call.cleanups.push(hold.release)
    return hold
  }

  async function pressAt(
    host: BrowserHost,
    operation: BrowserRefOperation,
    target: Target,
    call: ServedCall,
    picked?: { readonly x: number; readonly y: number },
  ): Promise<BrowserOutcome | undefined> {
    const point = await placeOf(host, operation, target, call, picked)
    if ("refused" in point) return point.refused
    const stopped = abandonedOutcome(operation, call)
    if (stopped !== undefined) return stopped
    const hold = holdPage(host, call)
    try {
      const at = scaled({ x: Math.round(point.x), y: Math.round(point.y) }, await hold.scale)
      const early = abandonedOutcome(operation, call)
      if (early !== undefined) return early
      if (host.signInOpen()) return signInRefusal(operation)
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
    } finally {
      hold.release()
    }
  }

  async function clickRef(
    host: BrowserHost,
    args: unknown,
    call: ServedCall,
  ): Promise<BrowserOutcome> {
    const target = await locate(host, "click_ref", args, call)
    if (!target.ok) return target.outcome
    const picked =
      isRecord(args) && typeof args.x === "number" && typeof args.y === "number"
        ? { x: args.x, y: args.y }
        : undefined
    try {
      return (
        (await pressAt(host, "click_ref", target, call, picked)) ?? {
          ok: true,
          result: { operation: "click_ref", url: target.url },
        }
      )
    } finally {
      await target.release()
    }
  }

  async function typeRef(
    host: BrowserHost,
    args: unknown,
    call: ServedCall,
  ): Promise<BrowserOutcome> {
    const text = readArgument(args, "text", MAX_TEXT_LENGTH)
    if (!text.ok) return refusal("type_ref", "invalid_arguments", text.message)
    const target = await locate(host, "type_ref", args, call)
    if (!target.ok) return target.outcome
    try {
      return await typeAt(host, target, text.value, call)
    } finally {
      await target.release()
    }
  }

  async function typeAt(
    host: BrowserHost,
    target: Target,
    text: string,
    call: ServedCall,
  ): Promise<BrowserOutcome> {
    const session = target.frame?.sessionId
    const focused = await callOn(target.contents, target.nodeId, FOCUS_FIELD, session)
    const stopped = abandonedOutcome("type_ref", call)
    if (stopped !== undefined) return stopped
    if (host.signInOpen()) return signInRefusal("type_ref")
    if (focused !== true) {
      return refusal("type_ref", "element_not_found", "the element does not take text", {
        url: target.url,
      })
    }
    if (KEYS_TEXT.test(text)) {
      for (const key of text) {
        const late = abandonedOutcome("type_ref", call)
        if (late !== undefined) return late
        const press = { type: "keyDown", key, text: key }
        await send(target.contents, "Input.dispatchKeyEvent", press)
        await send(target.contents, "Input.dispatchKeyEvent", { type: "keyUp", key })
      }
    } else {
      await send(target.contents, "Input.insertText", { text })
    }
    return { ok: true, result: { operation: "type_ref", url: target.url } }
  }

  async function attachFiles(
    host: BrowserHost,
    args: unknown,
    call: ServedCall,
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
    const target = await locate(host, operation, args, call)
    if (!target.ok) return target.outcome
    const { contents, url } = target

    await send(contents, "Page.enable")
    await send(contents, "Page.setInterceptFileChooserDialog", { enabled: true })
    const chooser = nextFileChooser(contents)
    call.cleanups.push(() => chooser.release())
    const { sessionId } = target.frame ?? {}
    try {
      if (sessionId !== undefined) {
        await send(contents, "Page.enable", undefined, sessionId)
        await send(contents, "Page.setInterceptFileChooserDialog", { enabled: true }, sessionId)
      }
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
      const input = { files, backendNodeId: opened.backendNodeId }
      await send(contents, "DOM.setFileInputFiles", input, sessionId)
      return { ok: true, result: { operation, url } }
    } finally {
      chooser.release()
      await send(contents, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(
        () => undefined,
      )
      await target.release()
    }
  }

  async function serve(
    operation: BrowserOperation,
    args: unknown,
    call: ServedCall,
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
    if (operation === "dialogs") {
      const publishing = isRecord(args) && args.watch === true
      if (publishing) startWatch(host, clientId)
      else stopWatch()
      host.fixPage(publishing ? clientId : undefined)
      return { ok: true, result: { operation, url: "" } }
    }
    if (host.webContents !== undefined && host.clientId !== clientId) {
      return refusal(
        operation,
        "browser_unavailable",
        "the open browser belongs to another client's conversation",
      )
    }
    keepWatch()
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
          return await snapshot(host, args, call)
        case "picture":
          return await picture(host, call)
        case "point":
          return await point(host, args, call)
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
    const call: ServedCall = { abandoned: false, cleanups: [] }
    return withinDeadline(serve(operation, args, call, clientId), deadlineMs, () => {
      // The answer is the deadline's; whatever the page still holds for this call is no longer the
      // caller's, so it must not reach the document.
      call.abandoned = true
      for (const cleanup of call.cleanups) cleanup()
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
