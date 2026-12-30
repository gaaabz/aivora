import { randomBytes } from "node:crypto"
import { type BrowserPageDialog, PUBLICATION_PAGE } from "@aivora/contracts"
import {
  BaseWindow,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type CallbackResponse,
  type Event as ElectronEvent,
  type NativeImage,
  type OnBeforeRequestListenerDetails,
  type Rectangle,
  type Session,
  type WebContents,
  WebContentsView,
} from "electron"
import type { AccessView } from "./browser-access.ts"
import { checkViewBounds, fitViewBounds, fixedPagePlace } from "./browser-bounds.ts"
import { watchDialogs } from "./browser-dialogs.ts"
import {
  type BrowserRefusal,
  browserPartitionName,
  browserViewPreferences,
  checkNavigation,
  clientProfileId,
  createOriginAllowlist,
  DEFAULT_BROWSER_PROFILE_ID,
  documentRequestFilter,
  downloadRefusal,
  isSignInPage,
  loadFailureRefusal,
  type OriginAllowlist,
  permissionRefusal,
  recordedUrl,
} from "./browser-policy.ts"
import { send } from "./browser-service.ts"

/**
 * S5 a/S5 b: the embedded browser as a first-class surface of the window.
 *
 * A `WebContentsView` rather than the deprecated `BrowserView`: on Electron 38 it is the
 * supported way to put a second, independent `webContents` inside the app window, it
 * takes a full `webPreferences` object (so the partition and every security flag are
 * explicit), and it exposes `webContents` for the CDP automation T12 needs without
 * giving an agent a raw handle.
 *
 * What the module enforces, not just documents:
 *
 * - its own partition, never the app's session. Without a client it is in memory and unique per
 *   opening, so a reopened view cannot inherit the previous cookie jar even within one run; with a
 *   client it is that client's persistent profile (`browser-profiles.ts`);
 * - no Node, no preload bridge, `contextIsolation` and `sandbox` on (`browser-policy.ts`);
 * - default-deny for every **document**: the first load, every navigation the page starts,
 *   every server-side redirect *and every frame document* go through the same allowlist,
 *   and a refusal is reported with the blocked origin named. Two mechanisms, one rule:
 *   the main-frame navigations Electron reports are stopped on `will-navigate`/
 *   `will-redirect` so the current page stays put, and every document request — including
 *   the sub-frames those events never mention — is checked on
 *   `webRequest.onBeforeRequest` before it leaves the app. The passive sub-resources an
 *   allowed page pulls — images, fonts, `fetch` — are not documents and stay allowed
 *   (`browser-policy.ts`);
 * - closing detaches and destroys the view and removes its session listeners. An in-memory session
 *   is cleared with it; a client's profile is kept until the person deletes it;
 * - no page permission and no download is granted.
 *
 * Observations leave through `onEvent` (`opened`/`navigated`/`refused`/`closed`), which is
 * what the audit (contract §7 `webview.navigate`) and the caller's log consume.
 */

export type BrowserEvent =
  | {
      readonly type: "opened"
      readonly profileId: string
      readonly partition: string
      readonly url: string
    }
  | { readonly type: "navigated"; readonly profileId: string; readonly url: string }
  | { readonly type: "refused"; readonly profileId: string; readonly refusal: BrowserRefusal }
  | {
      readonly type: "teardown_failed"
      readonly profileId: string
      readonly partition: string
      readonly message: string
    }
  | { readonly type: "closed"; readonly profileId: string; readonly partition: string }

export type BrowserOpenResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly refusal: BrowserRefusal }

export interface BrowserHostOptions {
  /** The application window the embedded browser is a surface of. */
  readonly window: BrowserWindow
  /** Declared origins; anything else is refused. An empty list allows nothing. */
  readonly allowedOrigins: readonly string[]
  readonly profileId?: string
  readonly clients?: {
    allowedOrigins(clientId: string): readonly string[]
    partition(clientId: string): string
  }
  readonly onEvent?: (event: BrowserEvent) => void
  readonly onPage?: (url: string | undefined) => void
  readonly onClientView?: (view: AccessView) => () => void
}

export interface PageSize {
  readonly width: number
  readonly height: number
}

export interface CaptureRequest {
  readonly maxSide: number
  readonly page: PageSize
  ready(size: PageSize): Promise<void>
}

export interface ViewPicture {
  readonly jpeg: string
  readonly width: number
  readonly height: number
}

export interface PageHold {
  readonly scale: Promise<number>
  release(): void
}

export interface BrowserHost {
  /** The scope's browser profile (§5), recorded with every navigation. */
  readonly profileId: string
  readonly clientId: string | undefined
  /** The live partition, or `undefined` when nothing is open. */
  readonly partition: string | undefined
  /** The hosted page, for the automation channel (T12); `undefined` when closed. */
  readonly webContents: WebContents | undefined
  isOpen(): boolean
  /** Opens the surface at `url`, or navigates the open one. Refusals are returned. */
  open(url: string, clientId?: string): Promise<BrowserOpenResult>
  signInOpen(): boolean
  /**
   * Whether this profile's allowlist admits one **document** (S5 b), with the same refusal `open`
   * would give. T12's tools ask it about the document they are about to touch: an element outside
   * an allowlisted document is never clicked, read or typed into.
   */
  checkDocument(url: string): BrowserRefusal | undefined
  setBounds(bounds: unknown, clientId?: unknown): boolean
  fixPage(clientId: string | undefined): void
  holdPage(): PageHold
  showing(clientId: string): boolean
  allows(url: string, clientId: string): boolean
  watchDialogs(
    clientId: string | undefined,
    onDialog: (dialog: BrowserPageDialog) => void,
  ): () => void
  capture(request: CaptureRequest, signal: AbortSignal): Promise<ViewPicture | undefined>
  /** Destroys the view, and clears its session when it has no client. Idempotent. */
  close(): Promise<void>
}

/** Narrowest useful panel; below this the surface would be unusable. */
const MIN_PANEL_WIDTH = 360

const STOP_LOADING_TIMEOUT_MS = 2_000

const PICTURE_QUALITY = 75
const NEXT_FRAME_MS = 500
const CAPTURE_RETRY_MS = 100
const NEXT_FRAME =
  "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))"

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const toWindow = (length: number, zoom: number): number => Math.ceil(length * zoom - 0.001)
const toPage = (length: number, zoom: number): number => Math.floor(length / zoom + 0.001)

function pictureOf(image: NativeImage, maxSide: number): ViewPicture {
  const size = image.getSize()
  const scale = Math.min(1, maxSide / Math.max(size.width, size.height))
  const fitted =
    scale === 1
      ? image
      : image.resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        })
  return { jpeg: fitted.toJPEG(PICTURE_QUALITY).toString("base64"), ...fitted.getSize() }
}

const POPUP_SIZE = { width: 620, height: 720 } as const

interface DialogWatch {
  readonly clientId: string | undefined
  readonly onDialog: (dialog: BrowserPageDialog) => void
  release: (() => void) | undefined
}

interface OpenView {
  readonly view: WebContentsView
  readonly clientId: string | undefined
  readonly profileId: string
  readonly allowlist: OriginAllowlist
  readonly partition: string
  readonly channel: Session
  popupOpen(): boolean
  /** Removes every listener and destroys the page; safe to call once. */
  detach(): void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function loadErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" ? code : "the page did not load"
}

async function stopLoading(contents: WebContents): Promise<void> {
  if (!contents.isLoading()) return
  await new Promise<void>((resolve) => {
    const settle = (): void => {
      clearTimeout(timer)
      contents.off("did-stop-loading", settle)
      contents.off("destroyed", settle)
      setImmediate(resolve)
    }
    const timer = setTimeout(settle, STOP_LOADING_TIMEOUT_MS)
    contents.on("did-stop-loading", settle)
    contents.on("destroyed", settle)
    contents.stop()
  })
}

export function createBrowserHost(options: BrowserHostOptions): BrowserHost {
  const { window } = options
  const defaultProfileId = options.profileId ?? DEFAULT_BROWSER_PROFILE_ID
  const defaultAllowlist = createOriginAllowlist(options.allowedOrigins)
  const report = options.onEvent ?? ((): void => {})
  const showPage = options.onPage ?? ((): void => {})

  let current: OpenView | undefined
  /** Set by a guard that just blocked a navigation, consumed by the `open()` in flight. */
  let pendingRefusal: BrowserRefusal | undefined
  let lastOpen = 0
  let requested: Rectangle | null | undefined
  let shownFor: unknown
  let dialogs: DialogWatch | undefined
  let staged:
    | { readonly view: WebContentsView; parked: boolean; moved: boolean; giveBack(): void }
    | undefined
  let fixedFor: string | undefined
  let fixed = false
  let committed = false
  let emulated: number | undefined
  let applied: Promise<void> = Promise.resolve()
  let late = false
  const holds = new Set<PageHold>()

  function attachDialogs(open: OpenView): void {
    if (dialogs === undefined || dialogs.clientId !== open.clientId) return
    dialogs.release ??= watchDialogs(open.view.webContents, dialogs.onDialog)
  }

  function releaseDialogs(): void {
    dialogs?.release?.()
    if (dialogs !== undefined) dialogs.release = undefined
  }

  function panelBounds(): Rectangle {
    const { width, height } = window.getContentBounds()
    if (requested !== undefined && requested !== null) {
      return fitViewBounds(requested, { width, height })
    }
    const panelWidth = Math.min(Math.max(MIN_PANEL_WIDTH, Math.round(width / 2)), width)
    return { x: Math.max(0, width - panelWidth), y: 0, width: panelWidth, height }
  }

  function layout(view: WebContentsView): void {
    if (view.webContents.isDestroyed()) return
    if (staged?.view === view && !staged.parked) {
      staged.moved = true
      return
    }
    const place = fixed ? fixedPlace() : undefined
    const visible = fixed ? place !== undefined : requested !== null
    if (holds.size > 0 && (fixed || emulated !== undefined)) {
      late = true
      if (staged === undefined) view.setVisible(visible)
      return
    }
    if (fixed && place === undefined) {
      if (staged === undefined) stage(view, PUBLICATION_PAGE, true)
      emulate(view.webContents, 1)
      return
    }
    if (staged !== undefined) {
      staged.giveBack()
      return
    }
    view.setVisible(visible)
    view.setBounds(place?.bounds ?? panelBounds())
    emulate(view.webContents, place?.scale)
  }

  function fixedPlace() {
    return committed && requested ? fixedPagePlace(panelBounds()) : undefined
  }

  function emulate(contents: WebContents, scale: number | undefined): void {
    if (!committed || scale === emulated) return
    emulated = scale
    const done =
      scale === undefined
        ? send(contents, "Emulation.clearDeviceMetricsOverride")
        : send(contents, "Emulation.setDeviceMetricsOverride", {
            ...PUBLICATION_PAGE,
            deviceScaleFactor: 0,
            mobile: false,
            scale,
            dontSetVisibleSize: true,
          })
    const turn = done.then(
      () => undefined,
      () => {
        if (applied === turn) emulated = Number.NaN
      },
    )
    applied = turn
  }

  function stage(view: WebContentsView, { width, height }: PageSize, parked = false): () => void {
    const bounds = view.getBounds()
    const visible = view.getVisible()
    const { x, y } = window.getNormalBounds()
    const host = new BaseWindow({
      x,
      y,
      width,
      height,
      useContentSize: true,
      show: false,
      frame: false,
      opacity: 0,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
    })
    host.setIgnoreMouseEvents(true)
    const giveBack = (): void => {
      if (staged?.giveBack !== giveBack) return
      const { moved, parked: wasParked } = staged
      staged = undefined
      view.setVisible(false)
      if (!host.isDestroyed()) host.contentView.removeChildView(view)
      if (current?.view === view && !window.isDestroyed() && !view.webContents.isDestroyed()) {
        window.contentView.addChildView(view)
        if (moved || wasParked || fixed) layout(view)
        else {
          view.setBounds(bounds)
          view.setVisible(visible)
        }
      }
      if (!host.isDestroyed()) host.destroy()
    }
    staged = { view, parked, moved: false, giveBack }
    view.setVisible(false)
    window.contentView.removeChildView(view)
    host.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width, height })
    view.setVisible(true)
    host.showInactive()
    return giveBack
  }

  function borrow(): (() => void) | undefined {
    const parked = staged
    if (parked === undefined) return undefined
    parked.parked = false
    let borrowed = true
    return () => {
      if (!borrowed) return
      borrowed = false
      if (staged !== parked) return
      parked.parked = true
      layout(parked.view)
    }
  }

  async function capture(
    { maxSide, page, ready }: CaptureRequest,
    signal: AbortSignal,
  ): Promise<ViewPicture | undefined> {
    const open = current
    if (open === undefined || staged?.parked === false || window.isDestroyed()) return undefined
    const contents = open.view.webContents
    const shown = !fixed && window.isVisible() && !window.isMinimized() && requested !== null
    const zoom = contents.getZoomFactor()
    const bounds = open.view.getBounds()
    const size = fixed
      ? PUBLICATION_PAGE
      : open.view.getVisible() || page.width === 0 || page.height === 0
        ? { width: bounds.width, height: bounds.height }
        : { width: toWindow(page.width, zoom), height: toWindow(page.height, zoom) }
    const giveBack = shown ? (): void => {} : (borrow() ?? stage(open.view, size))
    if (fixed) emulate(contents, 1)
    signal.addEventListener("abort", giveBack, { once: true })
    try {
      await applied
      while (!signal.aborted && !contents.isDestroyed()) {
        await ready({ width: toPage(size.width, zoom), height: toPage(size.height, zoom) })
        if (signal.aborted || contents.isDestroyed()) return undefined
        const drawn = contents.executeJavaScript(NEXT_FRAME).catch(() => undefined)
        await Promise.race([drawn, pause(NEXT_FRAME_MS)])
        if (signal.aborted || contents.isDestroyed()) return undefined
        const image = await contents.capturePage().catch(() => undefined)
        if (signal.aborted) return undefined
        if (image !== undefined && !image.isEmpty()) return pictureOf(image, maxSide)
        await pause(CAPTURE_RETRY_MS)
      }
      return undefined
    } finally {
      signal.removeEventListener("abort", giveBack)
      giveBack()
    }
  }

  function pageUrl(contents: WebContents): string {
    if (contents.isDestroyed()) return ""
    try {
      return contents.getURL()
    } catch {
      // A destroyed frame: the refusal is still reported, with an empty URL.
      return ""
    }
  }

  function profileIdOf(clientId: string | undefined): string {
    return clientId === undefined ? defaultProfileId : clientProfileId(clientId)
  }

  function allowlistOf(clientId: string | undefined): OriginAllowlist {
    return clientId === undefined
      ? defaultAllowlist
      : createOriginAllowlist(options.clients?.allowedOrigins(clientId) ?? [])
  }

  function partitionOf(clientId: string | undefined): string {
    if (clientId === undefined) {
      return browserPartitionName(defaultProfileId, randomBytes(8).toString("hex"))
    }
    if (options.clients === undefined) throw new Error("browser host: no client has a profile here")
    return options.clients.partition(clientId)
  }

  function createView(clientId: string | undefined, allowlist: OriginAllowlist): OpenView {
    const profileId = profileIdOf(clientId)
    const partition = partitionOf(clientId)
    let popup: BrowserWindow | undefined
    const view = new WebContentsView({ webPreferences: browserViewPreferences(partition) })
    const contents = view.webContents
    const channel = contents.session

    fixed = clientId !== undefined && clientId === fixedFor
    committed = false
    emulated = undefined
    applied = Promise.resolve()
    late = false
    holds.clear()
    window.contentView.addChildView(view)
    layout(view)
    contents.once("did-navigate", () => {
      if (current?.view !== view) return
      committed = true
      layout(view)
    })

    const relayout = (): void => {
      layout(view)
    }
    window.on("resize", relayout)

    // Layer 1, main frame: the navigations Electron reports — a link, a
    // `window.location` assignment, or a server-side redirect. `preventDefault` keeps the
    // current document in place, which a cancelled request cannot do: cancelling a
    // main-frame request makes Chromium commit an error page *at the refused URL*.
    const guardNavigation = (details: ElectronEvent<{ url: string }>): void => {
      const refusal = checkNavigation(details.url, allowlist)
      if (refusal === undefined) return
      details.preventDefault()
      pendingRefusal = refusal
      report({ type: "refused", profileId, refusal })
    }
    contents.on("will-navigate", guardNavigation)
    contents.on("will-redirect", guardNavigation)

    // Layer 2, every document: Electron emits `will-navigate`/`will-redirect` for the main
    // frame only, so a page that embeds `<iframe src="http://elsewhere/">` would render a
    // foreign document without any event ever firing. `webRequest` does see sub-frame
    // document requests — `documentRequestFilter()` is what narrows it to documents — and
    // cancelling here refuses the frame before its request leaves the app. It also covers
    // any main-frame document request the events above did not report.
    const guardDocumentRequest = (
      details: OnBeforeRequestListenerDetails,
      callback: (response: CallbackResponse) => void,
    ): void => {
      const refusal = checkNavigation(details.url, allowlist)
      if (refusal === undefined) {
        callback({})
        return
      }
      // Only a refused main document belongs to the `open()` that is in flight; a refused
      // frame is reported — never silently dropped — without failing the page around it.
      if (details.resourceType === "mainFrame") pendingRefusal = refusal
      report({ type: "refused", profileId, refusal })
      callback({ cancel: true })
    }
    channel.webRequest.onBeforeRequest(documentRequestFilter(), guardDocumentRequest)

    const reportNavigation = (_event: ElectronEvent, url: string): void => {
      report({ type: "navigated", profileId, url: recordedUrl(url) })
    }
    contents.on("did-navigate", reportNavigation)
    contents.on("did-navigate", (_event, url) => showPage(url))
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame) showPage(url)
    })

    const releaseAccess =
      clientId === undefined
        ? undefined
        : options.onClientView?.({ contents, clientId, cookies: channel.cookies })

    const popupOpen = (): boolean => popup !== undefined && !popup.isDestroyed()
    const popupOptions: BrowserWindowConstructorOptions = {
      ...POPUP_SIZE,
      parent: window,
      autoHideMenuBar: true,
      webPreferences: browserViewPreferences(partition),
    }
    contents.setWindowOpenHandler(({ url }) => {
      const refusal = checkNavigation(url, allowlist)
      if (refusal !== undefined) {
        report({ type: "refused", profileId, refusal })
        return { action: "deny" }
      }
      if (clientId === undefined || popupOpen() || !isSignInPage(url)) return { action: "deny" }
      return { action: "allow", overrideBrowserWindowOptions: popupOptions }
    })
    contents.on("did-create-window", (created) => {
      popup = created
      created.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
      created.webContents.on("will-navigate", guardNavigation)
      created.webContents.on("will-redirect", guardNavigation)
      created.webContents.on("did-navigate", reportNavigation)
    })

    // S5 d: no page permission is granted (media, geolocation, notifications, …), and the
    // request — not the constant check — is what gets reported, so the log stays legible.
    channel.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(false)
      report({
        type: "refused",
        profileId,
        refusal: permissionRefusal(pageUrl(contents), permission),
      })
    })
    channel.setPermissionCheckHandler(() => false)

    // S5 d: no downloads. This is also why nothing can be written to disk from the page.
    const onDownload = (event: ElectronEvent): void => {
      event.preventDefault()
      report({ type: "refused", profileId, refusal: downloadRefusal(pageUrl(contents)) })
    }
    channel.on("will-download", onDownload)

    // If the page goes away for any reason other than `close()` — a window closing, a
    // crash of the hosted renderer — the host finishes its own teardown instead of
    // keeping a half-open surface alive.
    contents.once("destroyed", () => {
      if (current?.view === view) void close()
    })

    const detach = (): void => {
      if (staged?.view === view) staged.giveBack()
      releaseAccess?.()
      releaseDialogs()
      if (!window.isDestroyed()) {
        window.off("resize", relayout)
        window.contentView.removeChildView(view)
      }
      if (popup !== undefined && !popup.isDestroyed()) popup.destroy()
      if (!contents.isDestroyed()) contents.close()
      channel.off("will-download", onDownload)
      channel.webRequest.onBeforeRequest(null)
      channel.setPermissionRequestHandler(null)
      channel.setPermissionCheckHandler(null)
    }

    return { view, clientId, profileId, allowlist, partition, channel, popupOpen, detach }
  }

  async function open(url: string, clientId?: string): Promise<BrowserOpenResult> {
    const wanted = allowlistOf(clientId).origins.join()
    while (
      current !== undefined &&
      (current.clientId !== clientId || current.allowlist.origins.join() !== wanted)
    ) {
      await close()
    }
    if (window.isDestroyed()) {
      throw new Error("browser host: the application window is gone, nothing can be opened")
    }

    const profileId = profileIdOf(clientId)
    const allowlist = allowlistOf(clientId)
    const refused = checkNavigation(url, allowlist)
    if (refused !== undefined) {
      report({ type: "refused", profileId, refusal: refused })
      return { ok: false, refusal: refused }
    }

    lastOpen += 1
    const thisOpen = lastOpen
    let open = current
    if (open === undefined || open.view.webContents.isDestroyed()) {
      if (open !== undefined) open.detach()
      open = createView(clientId, allowlist)
      current = open
      attachDialogs(open)
      report({ type: "opened", profileId, partition: open.partition, url: recordedUrl(url) })
    }

    const contents = open.view.webContents
    await stopLoading(contents)
    if (thisOpen !== lastOpen || current !== open || contents.isDestroyed()) {
      return { ok: false, refusal: loadFailureRefusal(url, "ERR_ABORTED") }
    }

    pendingRefusal = undefined
    try {
      await contents.loadURL(url)
    } catch (error) {
      const code = thisOpen === lastOpen ? loadErrorCode(error) : "ERR_ABORTED"
      const failure = pendingRefusal ?? loadFailureRefusal(url, code)
      pendingRefusal = undefined
      return { ok: false, refusal: failure }
    }

    const duringLoad = pendingRefusal
    pendingRefusal = undefined
    if (duringLoad !== undefined) return { ok: false, refusal: duringLoad }
    return { ok: true, url: pageUrl(contents) }
  }

  async function close(): Promise<void> {
    const open = current
    if (open === undefined) return
    current = undefined
    pendingRefusal = undefined

    const { profileId } = open
    open.detach()
    report({ type: "closed", profileId, partition: open.partition })
    showPage(undefined)

    if (open.clientId !== undefined) {
      open.channel.flushStorageData()
      await open.channel.cookies.flushStore().catch((error: unknown) => {
        report({
          type: "teardown_failed",
          profileId,
          partition: open.partition,
          message: messageOf(error),
        })
      })
      return
    }

    // "Clear with it" (S5 b): an in-memory session holds the cookie jar, the localStorage store and
    // the cache in memory. Dropping the last reference is the guarantee; clearing is what
    // makes the guarantee observable instead of incidental.
    try {
      await open.channel.clearStorageData()
      await open.channel.clearCache()
    } catch (error) {
      report({
        type: "teardown_failed",
        profileId,
        partition: open.partition,
        message: messageOf(error),
      })
    }
  }

  // S5 b: closing the window tears the surface down. Electron does not destroy a
  // `WebContentsView`'s page when the window that owns it goes away, so the host does it
  // itself rather than leaking a live page behind a closed window.
  const onWindowClosed = (): void => {
    void close()
  }
  window.once("closed", onWindowClosed)

  return {
    get profileId() {
      return current?.profileId ?? defaultProfileId
    },
    get clientId() {
      return current?.clientId
    },
    get partition() {
      return current?.partition
    },
    get webContents() {
      const contents = current?.view.webContents
      return contents === undefined || contents.isDestroyed() ? undefined : contents
    },
    isOpen(): boolean {
      const contents = current?.view.webContents
      return contents !== undefined && !contents.isDestroyed()
    },
    signInOpen(): boolean {
      if (current === undefined) return false
      if (current.popupOpen()) return true
      const { webContents } = current.view
      return (
        !webContents.isDestroyed() &&
        webContents.mainFrame.framesInSubtree.some((frame) => isSignInPage(frame.url))
      )
    },
    checkDocument(url: string): BrowserRefusal | undefined {
      return checkNavigation(url, current?.allowlist ?? defaultAllowlist)
    },
    setBounds(bounds: unknown, clientId?: unknown): boolean {
      if (window.isDestroyed()) return false
      const { width, height } = window.getContentBounds()
      const checked = checkViewBounds(bounds, { width, height })
      if (!checked.ok) return false
      requested = checked.bounds
      shownFor = clientId
      if (current !== undefined) layout(current.view)
      return true
    },
    fixPage(clientId) {
      fixedFor = clientId
      if (current === undefined) return
      fixed = clientId !== undefined && current.clientId === clientId
      layout(current.view)
    },
    holdPage() {
      if (Number.isNaN(emulated) && current !== undefined) layout(current.view)
      const hold: PageHold = {
        scale: applied.then(() => {
          if (Number.isNaN(emulated)) throw new Error("the page did not take its fixed size")
          return emulated ?? 1
        }),
        release() {
          if (!holds.delete(hold) || holds.size > 0 || !late) return
          late = false
          if (current !== undefined) layout(current.view)
        },
      }
      holds.add(hold)
      return hold
    },
    showing: (clientId) =>
      shownFor === clientId &&
      requested !== null &&
      requested !== undefined &&
      requested.width > 0 &&
      requested.height > 0,
    allows: (url, clientId) => checkNavigation(url, allowlistOf(clientId)) === undefined,
    watchDialogs(clientId, onDialog) {
      releaseDialogs()
      const mine: DialogWatch = { clientId, onDialog, release: undefined }
      dialogs = mine
      if (current !== undefined && !current.view.webContents.isDestroyed()) attachDialogs(current)
      return () => {
        if (dialogs !== mine) return
        releaseDialogs()
        dialogs = undefined
      }
    },
    capture,
    open,
    close,
  }
}
