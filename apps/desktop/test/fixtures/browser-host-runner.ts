import { readdirSync, readFileSync, statSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { join } from "node:path"
import type {
  BrowserChannelEvent,
  BrowserOpenOutcome,
  BrowserOperation,
  BrowserOutcome,
  BrowserViewStatus,
  MainMessage,
} from "@aivora/contracts"
import {
  app,
  BaseWindow,
  BrowserWindow,
  nativeImage,
  session,
  type WebContents,
  type WebPreferences,
} from "electron"
import { type BrowserEvent, createBrowserHost } from "../../src/browser-host.ts"
import {
  DEFAULT_BROWSER_PROFILE_ID,
  originOf,
  parseAllowedOrigins,
} from "../../src/browser-policy.ts"
import { createBrowserProfiles } from "../../src/browser-profiles.ts"
import { type BrowserService, createBrowserService } from "../../src/browser-service.ts"
import { createBrowserSurface } from "../../src/browser-surface.ts"

/**
 * The live wall of `browser-host.test.ts`: a real Electron main process that drives
 * the real `createBrowserHost`, and reports what the running app observed.
 *
 * It only drives and observes — every decision belongs to `src/browser-host.ts` and
 * `src/browser-policy.ts`, which is what makes this run evidence rather than a
 * reimplementation. The two loopback servers are the test's own fixture origin (the
 * allowed one) and a neighbouring port that must never be reached.
 *
 * Run as `electron <this file>`: `apps/desktop/package.json` is `type: module` and
 * Electron 38 runs a `.ts` entry through Node's type stripping, so no bundle step is
 * needed to exercise the source itself.
 */

const MARKER_TEXT = "aivora-fixture-marker"
const INNER_FRAME_MARKER = "aivora-inner-frame-marker"
/** What the fixture's button writes into `#marker` when it is really clicked. */
const CLICKED_MARKER = "aivora-clicked-marker"
/** What the fixture's input handler echoes once it really received typed text. */
const TYPED_MARKER = "aivora-typed-text"
/**
 * How long the deadline test is willing to wait for one call, when waiting *is* the subject.
 *
 * Short on purpose: it is what makes "a page that stopped answering" case a fraction of a second
 * instead of a hang, and the stalled page it answers against is a real busy renderer. It belongs to
 * that case alone, and to no other call: under load a real click of three round-trips through CDP,
 * and a read of the 1.2 MB page, both take longer than 600 ms on a page that is answering
 * perfectly well — a bound this short turned a loaded machine into "the page stopped answering",
 * and the call was refused as a `timeout`. Every other call takes the service's own default.
 */
const TOOL_DEADLINE_MS = 600

/** How long the stall fixture blocks its own renderer: past the deadline, then answering again. */
const STALL_MS = 1_500

/**
 * Electron 38 exposes `getLastWebPreferences()` at runtime but does not declare it, so the
 * applied flags are observed through this narrow shim instead of being asserted from the
 * object the app passed in: what matters is what the live page got.
 */
type ContentsWithPreferences = WebContents & {
  getLastWebPreferences(): Partial<WebPreferences>
}
const COOKIE_NAME = "aivora_browser_probe"
const COOKIE_VALUE = "cookie-value-2e91"
const STORAGE_VALUE = "localstorage-value-7b3c"

const userDataPath = requireEnv("AIVORA_BROWSER_TEST_USERDATA")
// Before ready: the harness's data dir is a throwaway, so the disk check at the end
// looks at everything this run wrote and nothing else.
app.setPath("userData", userDataPath)
// Downloads go to the harness's own scratch dir too: a blocked download is observed by
// that dir staying empty, never by looking at the user's real download folder.
const downloadsPath = requireEnv("AIVORA_BROWSER_TEST_DOWNLOADS")
app.setPath("downloads", downloadsPath)
// The harness closes and reopens windows on purpose; only the final step ends the app.
app.on("window-all-closed", () => {})

function requireEnv(name: string): string {
  const value = process.env[name]
  if (value === undefined || value.length === 0) throw new Error(`${name} is required`)
  return value
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface FixtureServer {
  readonly origin: string
  readonly hits: Record<string, number>
  close(): void
}

function fixturePage(foreignOrigin: string): string {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER_TEXT}</h1>
    <a id="out" href="${foreignOrigin}/linked">out</a>
    <a id="download" href="/download">download</a>
    <button id="bump" type="button">bump</button>
    <input id="field" type="text">
    <p id="echo"></p>
    <script>window.go = () => { window.location.href = "${foreignOrigin}/jsloc" }</script>
    <script>
      // Both handlers only run on a real event: the button on a dispatched click, the field on the
      // input event a text insertion produces. They are how a real input event is observed.
      document.getElementById("bump").addEventListener("click", () => {
        document.getElementById("marker").textContent = "${CLICKED_MARKER}"
      })
      const field = document.getElementById("field")
      field.addEventListener("input", () => {
        document.getElementById("echo").textContent = "typed:" + field.value
      })
    </script>
  </body></html>`
}

/**
 * The page that stops answering: it loads, then blocks its own renderer thread forever.
 *
 * It is the only honest way to observe the operation deadline — a real page that is really busy —
 * so the runner asks for it last and the app exits before the blocked thread matters.
 */
function hangPage(): string {
  return `<!doctype html><html><body>
    <h1 id="marker">aivora-hang-marker</h1>
    <script>setTimeout(() => { for (;;) {} }, 200)</script>
  </body></html>`
}

/**
 * The allowed page that embeds three foreign-adjacent things: a frame document from its own
 * origin, which must load; a frame document on the foreign origin, which must never be
 * requested; and a passive sub-resource (an image) on the foreign origin, which must load.
 *
 * All three live on one page on purpose: the allowlist governs documents — not "no frames
 * at all", and not "no requests at all".
 */
function framesPage(foreignOrigin: string): string {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER_TEXT}</h1>
    <iframe id="inner" src="/inner"></iframe>
    <iframe id="foreign" src="${foreignOrigin}/frame-doc"></iframe>
    <img id="pixel" src="${foreignOrigin}/pixel.png" alt="">
  </body></html>`
}

/**
 * The page that stalls and then recovers, with the two handlers that say what input it received.
 *
 * It is how "the input landed" is observed as a fact about the document rather than a claim about
 * the channel: the handlers only run on a real event, and what they wrote stays readable afterwards.
 */
function stallPage(): string {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER_TEXT}</h1>
    <button id="bump" type="button">bump</button>
    <input id="field" type="text">
    <p id="clicked">untouched</p>
    <p id="echo"></p>
    <script>
      document.getElementById("bump").addEventListener("click", () => {
        document.getElementById("clicked").textContent = "${CLICKED_MARKER}"
      })
      const field = document.getElementById("field")
      field.addEventListener("input", () => {
        document.getElementById("echo").textContent = "typed:" + field.value
      })
      // The stall is the harness's, not the page's: it blocks this renderer's thread for ms, so
      // every command queued behind it waits — which is exactly the page a deadline answers.
      window.block = (ms) => { const end = Date.now() + ms; while (Date.now() < end) {} }
    </script>
  </body></html>`
}

/** The allowed frame document: served from the allowed origin, so it may load. */
function innerFramePage(): string {
  return `<!doctype html><html><body><p id="inner">${INNER_FRAME_MARKER}</p></body></html>`
}

/** One line of the large page's body, repeated until the page is far past any transfer bound. */
const LARGE_PAGE_LINE = "aivora-large-page-line-0123456789-abcdefghij\n"
const LARGE_PAGE_REPEAT = 28_000

/**
 * A page whose body text is orders of magnitude larger than a read may transfer: sixteen times a
 * 64 KiB bound. It is how the bound is observed at its source — a page that really rendered this
 * much text — instead of by a claim about a number.
 */
function largePage(): string {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER_TEXT}</h1>
    <pre id="bulk">${LARGE_PAGE_LINE.repeat(LARGE_PAGE_REPEAT)}</pre>
  </body></html>`
}

/** The allowed origin: one page, one server-side redirect to the foreign origin. */
/**
 * The page whose click handler runs on the page's own later task, a whole second after the click.
 *
 * It is the shape of the race the click observation exists for, made deterministic: the input event is
 * dispatched and the call answered `ok` long before the handler writes, because the input pipeline
 * acks ahead of the DOM dispatch. An observation that stopped at the first readable read would miss
 * this handler every time; one that keeps polling finds it.
 */
const SLOW_HANDLER_MS = 1_000

function slowHandlerPage(): string {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER_TEXT}</h1>
    <button id="bump" type="button">bump</button>
    <script>
      document.getElementById("bump").addEventListener("click", () => {
        setTimeout(() => {
          document.getElementById("marker").textContent = "${CLICKED_MARKER}"
        }, ${String(SLOW_HANDLER_MS)})
      })
    </script>
  </body></html>`
}

function dialogsPage(frameOrigin: string, foreignOrigin: string): string {
  const at = (top: number, height: number, left = 10, width = 200) =>
    `position:absolute;box-sizing:border-box;left:${left}px;top:${top}px;width:${width}px;height:${height}px`
  return `<!doctype html><html><body style="margin:0">
    <button id="create" style="${at(20, 40)}">Crear</button>
    <iframe src="${frameOrigin}/dialog-frame" style="${at(200, 120)}"></iframe>
    <iframe src="${foreignOrigin}/frame-doc" style="${at(330, 60)}"></iframe>
    <button id="alert" style="${at(400, 40)}">Avisar</button>
    <button id="confirm" style="${at(450, 40)}">Confirmar</button>
    <button id="hold" style="${at(500, 40)}">Retener</button>
    <div role="alertdialog" aria-label="Aviso" style="${at(0, 160, 0, 260)};background:#fff">
      <button id="close" style="${at(100, 40)}">Cerrar</button>
    </div>
    <script>
      const on = (id, act) => {
        const button = document.getElementById(id)
        button.addEventListener("click", () => act(button))
      }
      on("create", (button) => { button.textContent = "Creado" })
      on("close", (button) => button.parentElement.remove())
      on("alert", (button) => { alert("Hola"); button.textContent = "Avisado" })
      on("confirm", (button) => { button.textContent = "Respuesta " + confirm("¿Seguir?") })
      on("hold", (button) => {
        addEventListener("beforeunload", (event) => event.preventDefault())
        button.textContent = "Retenido"
      })
    </script>
  </body></html>`
}

function dialogFramePage(): string {
  return `<!doctype html><html><body style="margin:0">
    <div role="dialog" aria-label="Novedades">
      <button id="later" style="width:120px;height:40px">Ahora no</button>
    </div>
    <script>
      const later = document.getElementById("later")
      later.addEventListener("click", () => { later.textContent = "Pospuesto" })
    </script>
  </body></html>`
}

function serveAllowed(foreignOrigin: string): Promise<FixtureServer> {
  const hits: Record<string, number> = {}
  const server = createServer((request, response) => {
    const path = request.url ?? "/"
    hits[path] = (hits[path] ?? 0) + 1
    if (path === "/redirect") {
      response.writeHead(302, { location: `${foreignOrigin}/redirected` })
      response.end()
      return
    }
    if (path === "/frames") {
      response.setHeader("content-type", "text/html")
      response.end(framesPage(foreignOrigin))
      return
    }
    if (path === "/hang") {
      response.setHeader("content-type", "text/html")
      response.end(hangPage())
      return
    }
    if (path.startsWith("/never")) return
    if (path === "/broken") {
      request.socket.destroy()
      return
    }
    if (path === "/dialogs") {
      const { port } = new URL(`http://${request.headers.host ?? ""}`)
      response.setHeader("content-type", "text/html; charset=utf-8")
      response.end(dialogsPage(`http://localhost:${port}`, foreignOrigin))
      return
    }
    if (path === "/dialog-frame") {
      response.setHeader("content-type", "text/html; charset=utf-8")
      response.end(dialogFramePage())
      return
    }
    if (path === "/inner") {
      response.setHeader("content-type", "text/html")
      response.end(innerFramePage())
      return
    }
    if (path === "/large") {
      response.setHeader("content-type", "text/html")
      response.end(largePage())
      return
    }
    if (path === "/slow-handler") {
      response.setHeader("content-type", "text/html")
      response.end(slowHandlerPage())
      return
    }
    if (path === "/stall") {
      response.setHeader("content-type", "text/html")
      response.end(stallPage())
      return
    }
    if (path === "/download") {
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-disposition": 'attachment; filename="aivora-probe-download.txt"',
      })
      response.end("download-body")
      return
    }
    response.setHeader("content-type", "text/html")
    response.end(fixturePage(foreignOrigin))
  })
  return listen(server, hits)
}

/** The foreign origin: nothing on it may be loaded as a document, so its hit count is the
 * evidence — for the frame document (zero hits) and for the page's passive image (hits).
 */
function serveForeign(): Promise<FixtureServer> {
  const hits: Record<string, number> = {}
  const server = createServer((request, response) => {
    const path = request.url ?? "/"
    hits[path] = (hits[path] ?? 0) + 1
    if (path === "/pixel.png") {
      // A real 1x1 PNG: the page's own <img> is a passive sub-resource, not a document.
      response.writeHead(200, { "content-type": "image/png" })
      response.end(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
          "base64",
        ),
      )
      return
    }
    response.setHeader("content-type", "text/html")
    response.end("<!doctype html><html><body><h1>foreign</h1></body></html>")
  })
  return listen(server, hits)
}

function listen(server: Server, hits: Record<string, number>): Promise<FixtureServer> {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        reject(new Error("fixture server did not bind a port"))
        return
      }
      resolve({
        origin: `http://127.0.0.1:${String(address.port)}`,
        hits,
        close: () => {
          server.close()
        },
      })
    })
  })
}

/**
 * What the live view's frame tree holds: for every frame, the URL its frame node names and
 * the URL of the document it actually committed, plus the rendered text of the allowed
 * frame.
 *
 * Both are recorded because they differ exactly where it matters: a frame whose document
 * was refused keeps the refused URL as its *pending* URL and commits no document of its
 * own — Chromium shows its internal `chrome-error://` page there — so only the committed
 * document says what the view really renders. `offList` therefore reports frames holding
 * a document with an http(s) origin other than the allowed one; the placeholders a frame
 * falls back to (`about:blank`, the error page) carry no origin and are not documents
 * from anywhere.
 */
async function frameEvidence(
  contents: WebContents,
  allowedOrigin: string,
): Promise<Record<string, unknown>> {
  const frames = contents.mainFrame.framesInSubtree
  const observed: { url: string; documentUrl: string | null }[] = []
  for (const frame of frames) {
    let documentUrl: string | null = null
    try {
      documentUrl = String(await frame.executeJavaScript("location.href"))
    } catch (error) {
      documentUrl = `error: ${messageOf(error)}`
    }
    observed.push({ url: frame.url, documentUrl })
  }

  const offList = observed
    .map((frame) => frame.documentUrl ?? "")
    .filter((documentUrl) => {
      const origin = originOf(documentUrl)
      return origin !== undefined && origin !== allowedOrigin
    })

  const allowedFrame = frames.find((frame) => frame.url === `${allowedOrigin}/inner`)
  let allowedFrameText: string | null = null
  if (allowedFrame !== undefined) {
    try {
      allowedFrameText = String(await allowedFrame.executeJavaScript("document.body.textContent"))
    } catch (error) {
      allowedFrameText = `error: ${messageOf(error)}`
    }
  }

  return { frames: observed, offList, allowedFrameText }
}

/** What one served call answered, plus what it made the surface report and how long it took. */
interface ServedCall {
  readonly answer: BrowserOutcome
  readonly events: BrowserChannelEvent[]
  readonly elapsedMs: number
}

type Serve = (operation: BrowserOperation, args: unknown) => Promise<ServedCall>

/** One served call's id namespace, so two services posting to the same channel cannot collide. */
type ServePrefix = "call" | "deadline"

/**
 * The tools' side of the runner: it plays the backend (one `browser.call`, then the answer) and
 * records what the service posted back, so every assertion below is about the real service talking
 * to the real surface.
 */
function makeServe(service: BrowserService, posted: MainMessage[], prefix: ServePrefix): Serve {
  let issued = 0
  return async (operation, args) => {
    issued += 1
    const id = `${prefix}-${String(issued)}`
    const before = posted.length
    const startedAt = Date.now()
    await service.handle({ type: "browser.call", id, operation, arguments: args })
    const elapsedMs = Date.now() - startedAt

    const messages = posted.slice(before)
    const answer = messages.find(
      (message) => message.type === "browser.result" && message.id === id,
    )
    if (answer === undefined || answer.type !== "browser.result") {
      throw new Error(`the service posted no answer for ${id}`)
    }
    return {
      answer: answer.ok
        ? { ok: true, result: answer.result }
        : { ok: false, refusal: answer.refusal },
      events: messages.flatMap((message) =>
        message.type === "browser.event" ? [message.event] : [],
      ),
      elapsedMs,
    }
  }
}

/** The answer to one call, or a thrown failure naming the refusal it got instead. */
function resultOfCall(served: ServedCall) {
  if (!served.answer.ok) {
    throw new Error(`expected a result, got: ${served.answer.refusal.message}`)
  }
  return served.answer.result
}

/**
 * S5 c, driven through `createBrowserService` against the live view: navigate, read, click, type,
 * the allowlist refusals, and the deadline. Nothing here mocks the host — `serve` is the backend's
 * end of the channel, which is exactly how the product drives it.
 */
async function runBrowserTools(input: {
  readonly host: ReturnType<typeof createBrowserHost>
  readonly serve: Serve
  /** The same, on the short deadline the deadline case is about. */
  readonly serveAtDeadline: Serve
  readonly allowedOrigin: string
  readonly foreign: FixtureServer
  readonly notOpen: ServedCall
}): Promise<Record<string, unknown>> {
  const { host, serve, serveAtDeadline, allowedOrigin, foreign } = input

  const navigate = await serve("navigate", { url: `${allowedOrigin}/` })
  const navigateResult = resultOfCall(navigate)
  const urlAfterNavigate = host.webContents?.getURL() ?? ""

  const firstRead = await serve("read_text", {})
  const firstText = resultOfCall(firstRead)
  if (firstText.operation !== "read_text") throw new Error("read_text answered another operation")

  // A click is hit-tested input: it needs the view to have rendered the document it holds, and this
  // is the first click of a freshly created view. See `awaitFrame` for why the answer alone cannot
  // tell whether the page received it.
  const frameBeforeClick = await awaitFrame(input.host.webContents)

  // The click's answer means the input event was dispatched, not that the page's handler has run:
  // the handler is the page's own task, so the text that observes it is polled to its own bound.
  const clicked = await serve("click", { selector: "#bump" })
  // Answered `ok` means the three input events were dispatched, not that the page's handler ran.
  // This probe records what the document held the moment the answer arrived, which is what tells
  // "the handler is still queued" apart from "the handler never ran": it is evidence in the report,
  // never an assertion.
  const markerAtClickAnswer = await pageTextProbe(input.host)
  const renderAtClickAnswer = await renderStateProbe(input.host)
  const afterClick = await observedText(serve, CLICKED_MARKER, HANDLER_TIMEOUT_MS)

  const typed = await serve("type", { selector: "#field", text: TYPED_MARKER })
  const echoAtTypeAnswer = await pageTextProbe(input.host)
  const afterType = await observedText(serve, `typed:${TYPED_MARKER}`, HANDLER_TIMEOUT_MS)

  const missingClick = await serve("click", { selector: "#no-such-element" })
  const missingType = await serve("type", { selector: "#no-such-element", text: "x" })

  // A handler that runs a moment after the answer: the click is `ok` when its input was dispatched,
  // and the page writes the marker a second later. Only a read that comes after the first one can
  // see it, which is exactly what the observation is for.
  await serve("navigate", { url: `${allowedOrigin}/slow-handler` })
  const frameBeforeSlowClick = await awaitFrame(input.host.webContents)
  const slowClicked = await serve("click", { selector: "#bump" })
  const slowObserved = await observedText(serve, CLICKED_MARKER, HANDLER_TIMEOUT_MS)
  // Back to the page the refusals below are about.
  await serve("navigate", { url: `${allowedOrigin}/` })

  const foreignBefore = { ...foreign.hits }
  const foreignNavigate = await serve("navigate", { url: `${foreign.origin}/refused-page` })
  const urlAfterForeign = host.webContents?.getURL() ?? ""
  const foreignAfter = { ...foreign.hits }

  // A document the allowlist never admitted, reached the one way the tools cannot: loading it
  // straight into the view. The document filter still cancels the request, so the page never
  // reaches the server — but whatever the view holds now, the tools refuse to touch it.
  const directLoad = host.webContents?.loadURL(`${foreign.origin}/directly`) ?? Promise.resolve()
  await directLoad.catch(() => {})
  await delay(400)
  const foreignDocument = await serve("read_text", {})
  const documentUrl = host.webContents?.getURL() ?? ""

  // A page whose body text is far larger than one read may transfer: what crosses the channel is
  // cut where the text is produced, and the cut is visible in the answer. The report carries the
  // size that crossed, not the text: a report has to survive its own pipe.
  await serve("navigate", { url: `${allowedOrigin}/large` })
  // Polled to `LARGE_READ_TIMEOUT_MS`: every attempt's own refusal is kept, and the assertions that
  // follow run on the read that answered, so a page that never answers still fails them.
  const largeRead = await readUntil(serve, (answer) => answer.ok, LARGE_READ_TIMEOUT_MS)
  const largeResult = largeRead.answer.ok ? largeRead.answer.result : undefined
  const largeText =
    largeResult !== undefined && largeResult.operation === "read_text" ? largeResult.text : ""

  // A call the deadline answered must leave nothing behind: the page stalls, both input calls are
  // answered as timed out, the page recovers, and what the caller was told had failed never reaches
  // the document (R4-side-effects-after-timeout).
  const page = host.webContents
  if (page === undefined) throw new Error("the stall page needs a live view")
  await serve("navigate", { url: `${allowedOrigin}/stall` })
  const stalled = page.executeJavaScript(`window.block(${String(STALL_MS)})`, true).catch(() => {})
  // The renderer is now inside the block, so every command the tools send queues behind it.
  await delay(50)
  const stalledClick = await serveAtDeadline("click", { selector: "#bump" })
  const stalledType = await serveAtDeadline("type", { selector: "#field", text: TYPED_MARKER })
  await stalled
  // Long enough for input that was not abandoned to be dispatched and handled.
  await delay(600)
  const afterRecovery = (await page.executeJavaScript(
    "JSON.stringify({ clicked: document.getElementById('clicked').textContent, echo: document.getElementById('echo').textContent, field: document.getElementById('field').value })",
    true,
  )) as string

  // The page that stops answering, last: a real busy renderer, and the operation's own deadline.
  const openedHang = await serve("navigate", { url: `${allowedOrigin}/hang` })
  await delay(500)
  const timedOut = await serveAtDeadline("read_text", {})

  return {
    notOpen: {
      answer: input.notOpen.answer,
      elapsedMs: input.notOpen.elapsedMs,
    },
    navigate: {
      answer: navigate.answer,
      result: navigateResult,
      url: urlAfterNavigate,
      events: navigate.events,
    },
    firstRead: { answer: firstRead.answer, text: firstText.text, url: firstText.url },
    click: {
      answer: clicked.answer,
      textAfter: afterClick.text,
      elapsedMs: clicked.elapsedMs,
      markerAtClickAnswer,
      renderAtClickAnswer,
      frameBeforeClick,
      attempts: afterClick.attempts,
      trail: afterClick.trail,
    },
    type: {
      answer: typed.answer,
      textAfter: afterType.text,
      elapsedMs: typed.elapsedMs,
      echoAtTypeAnswer,
      attempts: afterType.attempts,
      trail: afterType.trail,
    },
    missingClick: missingClick.answer,
    missingType: missingType.answer,
    slowHandler: {
      answer: slowClicked.answer,
      textAfter: slowObserved.text,
      attempts: slowObserved.attempts,
      trail: slowObserved.trail,
      handlerMs: SLOW_HANDLER_MS,
      frameBeforeClick: frameBeforeSlowClick,
    },
    foreignNavigate: {
      answer: foreignNavigate.answer,
      urlAfter: urlAfterForeign,
      hitsBefore: foreignBefore,
      hitsAfter: foreignAfter,
      events: foreignNavigate.events,
    },
    foreignDocument: {
      answer: foreignDocument.answer,
      documentUrl,
      hits: { ...foreign.hits },
    },
    largeRead: {
      ok: largeRead.answer.ok,
      refusal: largeRead.answer.ok ? undefined : largeRead.answer.refusal,
      attempts: largeRead.attempts,
      transferredBytes: Buffer.byteLength(largeText, "utf8"),
      truncated:
        largeResult !== undefined && largeResult.operation === "read_text"
          ? largeResult.truncated
          : undefined,
      startsWithMarker: largeText.startsWith(`${MARKER_TEXT}\n`),
      pageBytes: Buffer.byteLength(largePage(), "utf8"),
    },
    timeout: {
      open: openedHang.answer,
      answer: timedOut.answer,
      elapsedMs: timedOut.elapsedMs,
      deadlineMs: TOOL_DEADLINE_MS,
    },
    afterTimeout: {
      click: { answer: stalledClick.answer, elapsedMs: stalledClick.elapsedMs },
      type: { answer: stalledType.answer, elapsedMs: stalledType.elapsedMs },
      document: JSON.parse(afterRecovery) as Record<string, string>,
      stallMs: STALL_MS,
    },
  }
}

/** Every file under the throwaway data dir, so the test can look for leaked page data. */
function listFiles(root: string, relative = ""): string[] {
  const files: string[] = []
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const path = relative.length === 0 ? entry.name : `${relative}/${entry.name}`
    if (entry.isDirectory()) {
      files.push(`${path}/`, ...listFiles(root, path))
    } else {
      files.push(path)
    }
  }
  return files
}

/**
 * How long the observation of the page's own handler may take, in total.
 *
 * This is not a deadline under test and not a claim about a call: it is how long "the page has not
 * reported it yet" is allowed to last before the observation is called a failure. The click and the
 * text insertion are answered `ok` the moment their input events are dispatched, and the page's
 * handler is the page's own later task — under load that task can be a second or more behind the
 * answer, and no bound short enough to notice a wrong answer would also be long enough to wait for a
 * slow one. So the observation gets ten seconds — four hundred polls, against a handler that lands
 * in milliseconds when the page is healthy — and the short `TOOL_DEADLINE_MS` above stays with the
 * two calls whose subject *is* the deadline.
 *
 * Kept under the harness watchdog below, together with the two observations that may use it: the
 * bounds have to be ordered — this one, then the watchdog, then the spawning test's own — or a slow
 * page reports "the harness did not finish" instead of the text it actually showed.
 */
const HANDLER_TIMEOUT_MS = 10_000

/**
 * How long the large page's read may take, in total, through the harness's own short deadline.
 *
 * The deadline above is short on purpose — it is what makes "a page that stopped answering" a
 * fraction of a second instead of a wait — but it is not a claim about how long a read of a real
 * page may take: reading the 1.2 MB fixture is the heaviest thing the view does here, and under
 * load a first read can land past 600 ms. A deadline answering "not yet" is not the page
 * disagreeing, so that read gets its own bound instead of the deadline's.
 */
const LARGE_READ_TIMEOUT_MS = 10_000

/** How long to wait between two observations of the page, inside either bound above. */
const POLL_INTERVAL_MS = 25

/** What one polled read answered, and how many attempts it took to get there. */
interface PolledRead {
  readonly answer: BrowserOutcome
  readonly attempts: number
  /**
   * One entry per attempt, oldest first: what that read answered, spelled so the report can carry it.
   * A failure then says whether the page was readable and the condition simply not true yet, or the
   * page never answered at all — two different diagnoses, and the report has to tell them apart.
   */
  readonly trail: readonly string[]
}

/** How one attempt reads in `PolledRead.trail`: satisfied, readable but not yet, or refused and why. */
function attemptStep(answer: BrowserOutcome, satisfied: boolean): string {
  if (satisfied) return "ok+met"
  if (answer.ok) return "ok+unmet"
  return `refused:${answer.refusal.code}`
}

/** The text a successful `read_text` answered, or `""` when the read was refused. */
function textOf(answer: BrowserOutcome): string {
  return answer.ok && answer.result.operation === "read_text" ? answer.result.text : ""
}

/**
 * One `read_text`, repeated until its own answer satisfies `satisfied`, or the bound ends.
 *
 * Polling, not pacing, and polling of the condition itself rather than of a fixed pause. Both
 * "not yet" answers — a deadline's `timeout`, and an `ok` read whose text does not carry what the
 * page's handler is supposed to write — are polled again; see `retryable`. The last answer is
 * returned either way, so a condition that never holds fails the assertion that wanted it, carrying
 * what the page actually reported, instead of being waited away or crashing the runner: nothing here
 * can turn a missing observation into a pass.
 */
async function readUntil(
  serve: Serve,
  satisfied: (answer: BrowserOutcome) => boolean,
  deadlineMs: number,
): Promise<PolledRead> {
  const deadline = Date.now() + deadlineMs
  let polled = await serve("read_text", {})
  const trail = [attemptStep(polled.answer, satisfied(polled.answer))]
  while (!satisfied(polled.answer) && retryable(polled.answer) && Date.now() < deadline) {
    await delay(POLL_INTERVAL_MS)
    polled = await serve("read_text", {})
    trail.push(attemptStep(polled.answer, satisfied(polled.answer)))
  }
  return { answer: polled.answer, attempts: trail.length, trail: compact(trail) }
}

/**
 * The same steps, with each run of one step written once: "ok+unmet x386" carries every attempt of a
 * ten-second wait in one entry, so a report stays readable without dropping what it saw.
 */
function compact(steps: readonly string[]): string[] {
  const out: string[] = []
  let previous = ""
  let count = 0
  for (const step of steps) {
    if (step === previous) {
      count += 1
      continue
    }
    if (previous !== "") out.push(count > 1 ? `${previous} x${String(count)}` : previous)
    previous = step
    count = 1
  }
  if (previous !== "") out.push(count > 1 ? `${previous} x${String(count)}` : previous)
  return out
}

/**
 * Whether another read can still change this answer.
 *
 * Two answers are "not yet": a deadline that answered `timeout` (the page has not reported at all),
 * and a read that answered `ok` while the condition it is read for is still false. The second is the
 * one this harness got wrong: `Input.dispatchMouseEvent` and `Input.insertText` are acknowledged from
 * the input pipeline, before the page's own handler runs, so the first read after an `ok` click can
 * legitimately see the document the handler has not touched yet — and polling is exactly what tells
 * that apart from a handler that never ran. A read refused for any other reason is the answer, since
 * no amount of reading can change what it says.
 */
function retryable(answer: BrowserOutcome): boolean {
  return answer.ok || answer.refusal.code === "timeout"
}

/** What the page's own text said when the observation ended, and how it got there. */
interface ObservedText {
  readonly text: string
  readonly attempts: number
  readonly trail: readonly string[]
}

/**
 * The page's own text, polled until it carries `marker` — the text the page's handler writes when a
 * real input event reached it.
 *
 * What comes back is the page's last report, so the caller's `toContain` still fails on a click or a
 * text insertion that never landed. When no read reached the page at all, the refusal takes its
 * place: "the page never reported it" and "the page could not be read" are different failures, and
 * the assertion's message has to say which one it saw.
 */
async function observedText(
  serve: Serve,
  marker: string,
  deadlineMs: number,
): Promise<ObservedText> {
  const { answer, attempts, trail } = await readUntil(
    serve,
    (candidate) => textOf(candidate).includes(marker),
    deadlineMs,
  )
  const text = textOf(answer)
  if (text.length > 0) return { text, attempts, trail }
  const why = answer.ok
    ? "it answered no readable text"
    : `${answer.refusal.code}: ${answer.refusal.message}`
  return {
    text: `no read reached the page in ${String(deadlineMs)}ms over ${String(attempts)} attempts (${why}; trail ${trail.join(" ")})`,
    attempts,
    trail,
  }
}

/** The body text of the live page, read straight from the view: probe evidence, never an assertion. */
async function pageTextProbe(host: { readonly webContents?: WebContents }): Promise<string> {
  try {
    const contents = host.webContents
    if (contents === undefined) return "no view"
    const value = await contents.executeJavaScript(
      "document.body === null ? '' : document.body.innerText || document.body.textContent || ''",
      true,
    )
    return String(value).slice(0, 400)
  } catch (error) {
    return `probe failed: ${messageOf(error)}`
  }
}

/**
 * How the view was rendering when an input call's answer arrived: probe evidence, never an assertion.
 *
 * Hit-tested input only reaches a page that has produced a frame, so a click that was dispatched into
 * a view with no paint entry is a different story from one the page received and ignored.
 */
async function renderStateProbe(host: { readonly webContents?: WebContents }): Promise<string> {
  try {
    const contents = host.webContents
    if (contents === undefined) return "no view"
    const value = await contents.executeJavaScript(
      `JSON.stringify({ paints: performance.getEntriesByType("paint").map((e) => e.name), visibility: document.visibilityState, viewport: [innerWidth, innerHeight], readyState: document.readyState, focused: document.hasFocus() })`,
      true,
    )
    return String(value)
  } catch (error) {
    return `probe failed: ${messageOf(error)}`
  }
}

/**
 * Waits until the view has produced a compositor frame of the document it holds, and says whether it
 * did.
 *
 * Hit-tested input — a mouse press and release at a coordinate — is routed by the renderer's own
 * compositor, which needs a frame for the document before there is anything at that point to hit. A
 * click dispatched into a freshly navigated view can therefore be acknowledged by the input pipeline
 * and never reach the page at all: the call answers `ok` (its events were dispatched), and the page's
 * handler never runs, on a page that reads perfectly well. It is not a thing the product can observe
 * from its side of the channel, and no amount of polling afterwards can put the input back, so the
 * harness establishes the precondition a real user has — a rendered page — before it asks for a
 * click. Two frames, because the first is the one this wait is scheduled in and the second is the
 * first that can be committed with the document in place.
 *
 * The outcome is reported, never asserted: a view that produced no frame is named in the report, and
 * the click still has to land for the test to pass.
 */
const FRAME_WAIT_MS = 5_000

async function awaitFrame(contents: WebContents | undefined): Promise<string> {
  if (contents === undefined) return "no view"
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const waited = contents
      .executeJavaScript(
        "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r('frame'))))",
        true,
      )
      .then(
        () => "frame",
        (error: unknown) => `frame wait failed: ${messageOf(error)}`,
      )
    const expiry = new Promise<string>((settle) => {
      timer = setTimeout(() => settle(`no frame in ${String(FRAME_WAIT_MS)}ms`), FRAME_WAIT_MS)
    })
    return await Promise.race([waited, expiry])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function run(): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = {}
  const foreign = await serveForeign()
  const allowed = await serveAllowed(foreign.origin)
  const allowedOrigins = parseAllowedOrigins([allowed.origin])
  report.declaredOrigins = { origins: allowedOrigins.origins, rejected: allowedOrigins.rejected }

  const window = new BrowserWindow({ width: 960, height: 720, show: false })
  const events: BrowserEvent[] = []
  /** What the service posted to the backend: answers and forwarded observations, in order. */
  const posted: MainMessage[] = []
  let serviceRef: BrowserService | undefined
  const host = createBrowserHost({
    window,
    allowedOrigins: allowedOrigins.origins,
    profileId: DEFAULT_BROWSER_PROFILE_ID,
    onEvent: (event) => {
      events.push(event)
      // The audit lives in the backend (§7), so main forwards what the surface did.
      serviceRef?.forward(event)
    },
  })
  // The service's own bound, for every call that does not test the deadline: the same bound the
  // product runs with. `TOOL_DEADLINE_MS` above explains why the short one is not used here.
  const service = createBrowserService({
    host: () => host,
    post: (message) => posted.push(message),
  })
  // …and the harness's short one, used only by the calls whose subject *is* the deadline.
  const deadlineService = createBrowserService({
    host: () => host,
    post: (message) => posted.push(message),
    deadlineMs: TOOL_DEADLINE_MS,
  })
  serviceRef = service
  const serve = makeServe(service, posted, "call")
  const serveAtDeadline = makeServe(deadlineService, posted, "deadline")

  // Before anything is opened: the surface is not there, and that has to be a refusal.
  const notOpen = await serve("read_text", {})

  try {
    // (1) A first navigation outside the allowlist opens nothing at all.
    const firstOpen = await host.open(`${foreign.origin}/first`)
    report.firstOpen = {
      ok: firstOpen.ok,
      refusal: firstOpen.ok ? undefined : firstOpen.refusal,
      isOpen: host.isOpen(),
      partition: host.partition,
      // A copy: the live map keeps growing, and each stage's count is its own evidence.
      foreignHits: { ...foreign.hits },
    }

    // (2) The allowed origin opens, and the created view carries the whole posture.
    const opened = await host.open(`${allowed.origin}/`)
    const contents = host.webContents
    if (contents === undefined) throw new Error("open() created no web contents")
    const prefs = (contents as ContentsWithPreferences).getLastWebPreferences()
    report.opened = {
      ok: opened.ok,
      isOpen: host.isOpen(),
      partition: host.partition,
      childViews: window.contentView.children.length,
      prefs: {
        nodeIntegration: prefs.nodeIntegration,
        nodeIntegrationInSubFrames: prefs.nodeIntegrationInSubFrames,
        contextIsolation: prefs.contextIsolation,
        sandbox: prefs.sandbox,
        webSecurity: prefs.webSecurity,
        preload: prefs.preload,
        webviewTag: prefs.webviewTag,
        partition: prefs.partition,
      },
      sessionIsPartitionSession: contents.session === session.fromPartition(host.partition ?? ""),
      sessionIsAppSession: contents.session === session.defaultSession,
      storagePath: contents.session.getStoragePath(),
      page: JSON.parse(
        await contents.executeJavaScript(
          "JSON.stringify({ require: typeof require, process: typeof process, aivora: typeof window.aivora, module: typeof module })",
          true,
        ),
      ),
      text: await contents.executeJavaScript("document.getElementById('marker').textContent", true),
      url: contents.getURL(),
    }

    // (3) Every kind of navigation to the foreign origin is refused and counted.
    const blockedOpen = await host.open(`${foreign.origin}/elsewhere`)
    const urlAfterBlockedOpen = contents.getURL()

    await contents.executeJavaScript("document.getElementById('out').click()", true).catch(() => {})
    await delay(600)
    const urlAfterLink = contents.getURL()

    await contents.executeJavaScript("window.go()", true).catch(() => {})
    await delay(600)
    const urlAfterScript = contents.getURL()

    const blockedRedirect = await host.open(`${allowed.origin}/redirect`)
    await delay(400)
    const urlAfterRedirect = contents.getURL()
    report.blocked = {
      open: blockedOpen,
      link: urlAfterLink,
      script: urlAfterScript,
      redirect: blockedRedirect,
      urlAfterBlockedOpen,
      urlAfterRedirect,
      foreignHits: { ...foreign.hits },
    }

    // (3b) Frame documents are checked too. The allowed page embeds a frame on its own
    // origin, which must load, and a frame on the foreign origin, whose document must be
    // refused through the same event as a main-frame refusal and never be requested.
    const framesOpen = await host.open(`${allowed.origin}/frames`)
    await delay(1_500)
    report.frames = {
      ok: framesOpen.ok,
      foreignOrigin: foreign.origin,
      url: contents.getURL(),
      ...(await frameEvidence(contents, allowed.origin)),
      foreignFrameHits: foreign.hits["/frame-doc"] ?? 0,
      foreignImageHits: foreign.hits["/pixel.png"] ?? 0,
      foreignPaths: Object.keys(foreign.hits),
      refusals: events
        .filter(
          (event): event is Extract<BrowserEvent, { type: "refused" }> =>
            event.type === "refused" && event.refusal.url.includes("/frame-doc"),
        )
        .map((event) => ({
          reason: event.refusal.reason,
          url: event.refusal.url,
          origin: event.refusal.origin,
          message: event.refusal.message,
        })),
    }

    // Back to the plain fixture page for the remaining steps.
    await host.open(`${allowed.origin}/`)

    // (4) Nothing the page is not granted can happen from it.
    await contents.executeJavaScript("document.getElementById('download').click()", true)
    await delay(800)
    const notification = await contents.executeJavaScript("Notification.requestPermission()", true)
    await delay(200)
    // One page per opening: the hosted page cannot open a second window either.
    const popupRefused = await contents.executeJavaScript("window.open('/popup') === null", true)
    await delay(300)
    report.denied = {
      notification,
      downloads: readdirSync(app.getPath("downloads")),
      popupRefused,
      childViewsAfterPopup: window.contentView.children.length,
    }

    // (5) The page's own storage, then close, then reopen: nothing survives.
    await contents.session.cookies.set({
      url: allowed.origin,
      name: COOKIE_NAME,
      value: COOKIE_VALUE,
    })
    await contents.executeJavaScript(
      `localStorage.setItem(${JSON.stringify(COOKIE_NAME)}, ${JSON.stringify(STORAGE_VALUE)})`,
      true,
    )
    const firstPartition = host.partition
    const firstSession = contents.session
    report.beforeClose = {
      partition: firstPartition,
      cookies: (await firstSession.cookies.get({ url: allowed.origin })).length,
      localStorage: await contents.executeJavaScript(
        `localStorage.getItem(${JSON.stringify(COOKIE_NAME)})`,
        true,
      ),
    }

    await host.close()
    report.closed = {
      isOpen: host.isOpen(),
      webContentsDestroyed: contents.isDestroyed(),
      childViews: window.contentView.children.length,
      cookiesLeftInClosedSession: (await firstSession.cookies.get({ url: allowed.origin })).length,
      closedSessionStoragePath: firstSession.getStoragePath(),
    }

    const reopened = await host.open(`${allowed.origin}/`)
    const reopenedContents = host.webContents
    if (reopenedContents === undefined) throw new Error("reopen() created no web contents")
    report.reopened = {
      ok: reopened.ok,
      partition: host.partition,
      samePartition: host.partition === firstPartition,
      cookies: (await reopenedContents.session.cookies.get({ url: allowed.origin })).length,
      localStorage: await reopenedContents.executeJavaScript(
        `localStorage.getItem(${JSON.stringify(COOKIE_NAME)})`,
        true,
      ),
    }

    // (5a) S5 a: the window-chrome surface, over the real host. One surface, three methods, and the
    // three decisions it owns — refuse a second open instead of stacking a view, name the start page
    // or say there is none, and report the view's status rather than a memory of the request. The
    // child-view count is counted here, on the real window, because "one view" is a fact about it.
    const surface = createBrowserSurface({
      host: () => host,
      startUrl: () => `${allowed.origin}/start`,
    })
    // A second surface over the same host, with no start page configured: `open()` must say so.
    const startless = createBrowserSurface({ host: () => host, startUrl: () => undefined })

    const statusWhileOpen: BrowserViewStatus = await surface.status()
    const secondOpenWhileOpen: BrowserOpenOutcome = await surface.open(`${allowed.origin}/second`)
    const childViewsWhileOpen = window.contentView.children.length
    // Read from the host, not from step (2)'s `contents`: the close and reopen in step (5) replaced
    // the live view, and this is the one the surface is looking at.
    const pageUrlWhileOpen = host.webContents?.getURL() ?? ""

    const closeOutcomes: string[] = []
    for (const attempt of [1, 2]) {
      try {
        await surface.close()
        closeOutcomes.push(`${String(attempt)}:resolved`)
      } catch (error) {
        closeOutcomes.push(`${String(attempt)}:rejected:${messageOf(error)}`)
      }
    }
    const statusAfterClose = await surface.status()
    const childViewsAfterClose = window.contentView.children.length

    // Nothing may be requested before the allowlist admits it: the foreign server's count is the
    // evidence, and a refused open creates no view at all.
    const foreignBeforeSurface = { ...foreign.hits }
    const foreignOpen = await surface.open(`${foreign.origin}/from-the-button`)
    const foreignAfterSurface = { ...foreign.hits }
    const childViewsAfterForeignOpen = window.contentView.children.length
    const isOpenAfterForeignOpen = host.isOpen()

    // No URL and no start page: a refusal, not a click into silence.
    const noStartPage = await startless.open()

    // No URL and a start page: it opens where it was configured to, and the surface reports it.
    const startPageOpen = await surface.open()
    const statusAfterStartPage = await surface.status()
    const childViewsAfterStartPage = window.contentView.children.length
    const urlAfterStartPage = host.webContents?.getURL()

    // A second open while one is open is refused, and it changes neither the view nor its document.
    const secondOpenAfterStart = await surface.open(`${allowed.origin}/stacked`)
    const childViewsAfterSecondOpen = window.contentView.children.length
    const urlAfterSecondOpen = host.webContents?.getURL()

    report.surface = {
      statusWhileOpen,
      secondOpenWhileOpen,
      childViewsWhileOpen,
      pageUrlWhileOpen,
      closeOutcomes,
      statusAfterClose,
      childViewsAfterClose,
      foreignOpen,
      childViewsAfterForeignOpen,
      isOpenAfterForeignOpen,
      foreignHitsBefore: foreignBeforeSurface,
      foreignHitsAfter: foreignAfterSurface,
      noStartPage,
      startPageOpen,
      statusAfterStartPage,
      childViewsAfterStartPage,
      urlAfterStartPage,
      secondOpenAfterStart,
      childViewsAfterSecondOpen,
      urlAfterSecondOpen,
    }

    // (5b) S5 c: the four tools, over the channel the backend uses, against this live view.
    report.tools = await runBrowserTools({
      host,
      serve,
      serveAtDeadline,
      allowedOrigin: allowed.origin,
      foreign,
      notOpen,
    })

    // (6) Closing the application window tears the view down with it.
    const beforeWindowClose = host.webContents
    window.destroy()
    await delay(200)
    report.windowClosed = {
      webContentsDestroyed: beforeWindowClose?.isDestroyed() ?? false,
      isOpen: host.isOpen(),
    }

    report.events = events.map((event) => {
      if (event.type === "refused") {
        return {
          type: event.type,
          reason: event.refusal.reason,
          origin: event.refusal.origin,
          message: event.refusal.message,
        }
      }
      return event
    })
  } finally {
    foreign.close()
    allowed.close()
  }

  return report
}

async function clientProfilesEvidence(): Promise<Record<string, unknown>> {
  const foreign = await serveForeign()
  const allowed = await serveAllowed(foreign.origin)
  const window = new BrowserWindow({ width: 960, height: 720, show: false })
  const profiles = createBrowserProfiles({
    filePath: join(userDataPath, "browser-profiles.json"),
    partitionsDir: join(app.getPath("sessionData"), "Partitions"),
    sessionOf: (partition) => session.fromPartition(partition),
    closeView: () => host.close(),
    forgetAccesses: async () => {},
  })
  const events: BrowserEvent[] = []
  const host = createBrowserHost({
    window,
    allowedOrigins: [],
    clients: { allowedOrigins: () => [allowed.origin], partition: profiles.partition },
    onEvent: (event) => events.push(event),
  })
  const cookies = async (): Promise<number> =>
    (await host.webContents?.session.cookies.get({ url: allowed.origin }))?.length ?? -1
  const page = `${allowed.origin}/`

  try {
    await host.open(`${page}?token=secret-in-query#secret-in-fragment`, "client-a")
    const contents = host.webContents
    if (contents === undefined) throw new Error("the client's browser did not open")
    await contents.session.cookies.set({
      url: allowed.origin,
      name: COOKIE_NAME,
      value: COOKIE_VALUE,
      expirationDate: Date.now() / 1000 + 3600,
    })
    const partitionA = host.partition
    const windowsBefore = BrowserWindow.getAllWindows().length
    await contents.executeJavaScript("void window.open('/other')", true)
    await delay(300)
    const windowsAfterOther = BrowserWindow.getAllWindows().length
    await contents.executeJavaScript("void window.open('/login')", true)
    await delay(600)
    const popup = BrowserWindow.getAllWindows().find((candidate) => candidate !== window)
    const popupEvidence = {
      opened: BrowserWindow.getAllWindows().length - windowsBefore,
      otherOpened: windowsAfterOther - windowsBefore,
      sameSession: popup?.webContents.session === contents.session,
      signInOpen: host.signInOpen(),
    }

    await host.open(page, "client-b")
    const windowsAfterSwitch = BrowserWindow.getAllWindows().length
    const partitionB = host.partition
    const cookiesB = await cookies()
    const childViews = window.contentView.children.length

    await host.open(page, "client-a")
    const cookiesAfterReopen = await cookies()
    const deleted = await profiles.run({ operation: "delete", clientId: "client-a" })
    const cookiesAfterDelete = (
      await session.fromPartition(partitionA ?? "").cookies.get({ url: allowed.origin })
    ).length
    return {
      partitionA,
      partitionB,
      popup: popupEvidence,
      windowsAfterSwitch: windowsAfterSwitch - windowsBefore,
      cookiesB,
      childViews,
      cookiesAfterReopen,
      deleted,
      cookiesAfterDelete,
      isOpenAfterDelete: host.isOpen(),
      events: JSON.stringify(events),
    }
  } finally {
    foreign.close()
    allowed.close()
  }
}

async function navigationEvidence(): Promise<Record<string, unknown>> {
  const foreign = await serveForeign()
  const allowed = await serveAllowed(foreign.origin)
  const window = new BrowserWindow({ width: 960, height: 720, show: false })
  const host = createBrowserHost({ window, allowedOrigins: [allowed.origin] })
  const page = `${allowed.origin}/`
  const requested = async (path: string): Promise<void> => {
    while (allowed.hits[path] === undefined) await delay(10)
  }

  try {
    const first = await host.open(page)
    const contents = host.webContents
    if (contents === undefined) throw new Error("open() created no web contents")
    await contents.executeJavaScript(
      "void document.body.appendChild(Object.assign(document.createElement('iframe'), { src: '/never-frame' }))",
      true,
    )
    await requested("/never-frame")
    const loadingBefore = contents.isLoading()
    const order: string[] = []
    contents.on("did-stop-loading", () => order.push("stop"))
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) order.push("start")
    })
    const second = await host.open(`${page}second`)

    const replaced = host.open(`${allowed.origin}/never-replaced`)
    await requested("/never-replaced")
    const waiting = host.open(`${page}waiting`)
    const newest = host.open(`${page}newest`)
    const together = await Promise.all([replaced, waiting, newest])
    const urlAfterTogether = contents.getURL()

    const broken = await host.open(`${allowed.origin}/broken`)

    const pending = host.open(`${allowed.origin}/never-closed`)
    await requested("/never-closed")
    const duringClose = host.open(page)
    await host.close()
    const closed = await Promise.all([pending, duringClose])
    return {
      first,
      loadingBefore,
      order: order.slice(0, 2),
      second,
      together,
      urlAfterTogether,
      broken,
      closed,
      isOpenAfterClose: host.isOpen(),
    }
  } finally {
    window.destroy()
    foreign.close()
    allowed.close()
  }
}

function pixelsOf(picture: { image: string; width: number; height: number }) {
  const image = nativeImage.createFromBuffer(Buffer.from(picture.image, "base64"))
  const { width, height } = image.getSize()
  const pixels = image.toBitmap()
  return {
    sizeMatches: width === picture.width && height === picture.height,
    drawn: pixels.some((value, index) => Math.abs(value - (pixels[index % 4] ?? 0)) > 60),
  }
}

function pageHand(serve: Serve) {
  const look = async () => {
    const { answer } = await serve("snapshot", {})
    if (!answer.ok || answer.result.operation !== "snapshot") {
      throw new Error(`no snapshot: ${JSON.stringify(answer)}`)
    }
    return answer.result
  }
  const press = async (name: string) => {
    const node = (await look()).nodes.find((entry) => entry.name === name && entry.ref)
    return (await serve("click_ref", { ref: node?.ref ?? -1, name })).answer
  }
  const pressUntil = async (name: string, changed: string) => {
    const deadline = Date.now() + 8_000
    const answered: unknown[] = []
    let last: BrowserOutcome | undefined
    for (;;) {
      const page = await look()
      answered.push(...(page.answered ?? []))
      if (page.nodes.some((entry) => entry.name === changed)) return { changed: true, answered }
      if (Date.now() > deadline) return { changed: false, answered, last }
      last = await press(name)
      await delay(150)
    }
  }
  return { look, press, pressUntil }
}

async function dialogsEvidence(): Promise<Record<string, unknown>> {
  const foreign = await serveForeign()
  const allowed = await serveAllowed(foreign.origin)
  const { port } = new URL(allowed.origin)
  const window = new BrowserWindow({ width: 960, height: 720, show: false })
  const host = createBrowserHost({
    window,
    allowedOrigins: [allowed.origin, `http://localhost:${port}`],
  })
  const posted: MainMessage[] = []
  const service = createBrowserService({
    host: () => host,
    post: (message) => posted.push(message),
  })
  const serve = makeServe(service, posted, "call")
  const { look, press, pressUntil } = pageHand(serve)

  try {
    await serve("dialogs", { watch: true })
    await serve("navigate", { url: `${allowed.origin}/dialogs` })
    await awaitFrame(host.webContents)
    const first = await look()
    const covered = await press("Crear")
    const closed = await press("Cerrar")
    await delay(150)
    const created = await pressUntil("Crear", "Creado")
    const postponed = await pressUntil("Ahora no", "Pospuesto")
    const alerted = await pressUntil("Avisar", "Avisado")
    const confirmed = await pressUntil("Confirmar", "Respuesta false")
    const windows = BaseWindow.getAllWindows().length
    const layout = async () => {
      const view = host.webContents
      if (view === undefined) return "no view"
      const page = await view.executeJavaScript(
        "[innerWidth, innerHeight, scrollX, scrollY, devicePixelRatio, document.visibilityState].join(' ')",
      )
      const [bounds] = window.contentView.children.map((child) => child.getBounds())
      const place = bounds === undefined ? "away" : `${bounds.width}x${bounds.height}`
      const { width, height } = window.getContentBounds()
      return `page ${String(page)}, view ${place}, window ${width}x${height}`
    }
    const layouts = [`before: ${await layout()}`]
    let taking = true
    const watching = (async () => {
      while (taking) {
        const seen = `during: ${await layout()}`
        if (layouts.at(-1) !== seen) layouts.push(seen)
        await delay(10)
      }
    })()
    const { answer: picture } = await serve("picture", {})
    taking = false
    await watching
    layouts.push(`after: ${await layout()}`)
    const after = {
      visible: window.isVisible(),
      views: window.contentView.children.length,
      extraWindows: BaseWindow.getAllWindows().length - windows,
    }
    const shot =
      picture.ok && picture.result.operation === "picture"
        ? {
            jpeg: picture.result.image.startsWith("/9j/"),
            ...pixelsOf(picture.result),
            width: picture.result.width,
            height: picture.result.height,
            captureId: picture.result.captureId,
          }
        : { refused: picture }
    const at = async (x: number, y: number) => {
      const { answer } = await serve("point", { captureId: 1, x, y })
      const ref = answer.ok && answer.result.operation === "point" ? answer.result.ref : -1
      return (await look()).nodes.find((entry) => entry.ref === ref)?.name ?? "nothing"
    }
    const points = [await at(60, 40), await at(40, 220), await at(60, 360)]
    const inner = host.webContents?.mainFrame.frames.find(({ url }) =>
      url.endsWith("/dialog-frame"),
    )
    await inner?.executeJavaScript(
      `document.body.insertAdjacentHTML("beforeend", '<input id="pass" type="password">')`,
    )
    const signIn: string[] = []
    for (const operation of ["snapshot", "picture"] as const) {
      const { answer } = await serve(operation, {})
      signIn.push(answer.ok ? "answered" : answer.refusal.code)
    }
    await inner?.executeJavaScript(`document.getElementById("pass").remove()`)
    const held = await pressUntil("Retener", "Retenido")
    const { answer: leaving } = await serve("navigate", { url: `${allowed.origin}/` })
    const stayed = {
      code: leaving.ok ? "left" : leaving.refusal.code,
      url: host.webContents?.getURL(),
      answered: (await look()).answered,
    }
    await serve("dialogs", { watch: false })
    return {
      nodes: first.nodes,
      foreignOrigin: foreign.origin,
      origin: allowed.origin,
      covered,
      closed: closed.ok,
      created,
      postponed,
      alerted,
      confirmed,
      shot,
      layouts,
      after,
      points,
      signIn,
      held,
      stayed,
      listeners: host.webContents?.debugger.listenerCount("message"),
    }
  } finally {
    await host.close()
    window.destroy()
    foreign.close()
    allowed.close()
  }
}

async function floatingEvidence(): Promise<Record<string, unknown>> {
  const foreign = await serveForeign()
  const allowed = await serveAllowed(foreign.origin)
  const { port } = new URL(allowed.origin)
  const other = `http://localhost:${port}`
  const window = new BrowserWindow({ width: 960, height: 720, show: false })
  const host = createBrowserHost({
    window,
    allowedOrigins: [],
    clients: {
      allowedOrigins: () => [allowed.origin, other],
      partition: (clientId) => `floating-${clientId}`,
    },
  })
  const windowsBefore = BaseWindow.getAllWindows().length
  const place = { x: 20, y: 20, width: 320, height: 200 }
  const pageSize = async (): Promise<string> =>
    String(await host.webContents?.executeJavaScript("[innerWidth, innerHeight].join('x')"))
  const settledSize = async (expected: string): Promise<string> => {
    const deadline = Date.now() + 3_000
    for (;;) {
      const size = await pageSize()
      if (size === expected || Date.now() > deadline) return size
      await delay(25)
    }
  }
  const shownView = () => {
    const [bounds] = window.contentView.children.map((child) => child.getBounds())
    return bounds ?? "away"
  }

  try {
    window.showInactive()
    host.setBounds(place)
    host.fixPage("client-a")
    await host.open(`${other}/`, "client-a")
    const first = { size: await pageSize(), view: shownView() }
    await host.open(`${allowed.origin}/dialogs`, "client-a")
    const afterSwap = await pageSize()

    const posted: MainMessage[] = []
    const asPage = { ...host, clientId: undefined }
    const service = createBrowserService({
      host: () => asPage,
      post: (message) => posted.push(message),
    })
    const serve = makeServe(service, posted, "call")
    const { look, pressUntil } = pageHand(serve)
    await awaitFrame(host.webContents)
    const closing = await serve("click", { selector: "#close" })
    await delay(150)
    const framed = await pressUntil("Ahora no", "Pospuesto")
    const see = async () => {
      const { answer } = await serve("picture", {})
      if (!answer.ok || answer.result.operation !== "picture") {
        throw new Error(`no picture: ${JSON.stringify(answer)}`)
      }
      return answer.result
    }
    const picture = await see()
    const { captureId, width, height } = picture
    const pointed = await serve("point", {
      captureId,
      x: (60 * width) / 1280,
      y: (40 * height) / 800,
    })
    if (pointed.answer.ok && pointed.answer.result.operation === "point") {
      const { ref, x, y } = pointed.answer.result
      await serve("click_ref", { ref, name: "Crear", x, y })
    }
    await delay(300)
    const created = (await look()).nodes.some(({ name }) => name === "Creado")
    const afterPicture = shownView()

    const sizes: unknown[] = []
    for (const [width, height] of [
      [240, 150],
      [560, 600],
      [880, 550],
    ] as const) {
      host.setBounds({ x: 20, y: 20, width, height })
      const hold = host.holdPage()
      await hold.scale
      hold.release()
      sizes.push({ size: await pageSize(), view: shownView() })
    }

    host.setBounds(null)
    const hidden = {
      view: shownView(),
      size: await pageSize(),
      held: (await pressUntil("Retener", "Retenido")).changed,
      drawn: pixelsOf(await see()).drawn,
    }
    host.setBounds(place)
    const back = { size: await pageSize(), view: shownView() }

    host.fixPage(undefined)
    const released = await settledSize("320x200")
    await host.close()
    await host.open(`${allowed.origin}/`, "client-a")
    const chat = {
      size: await settledSize("320x200"),
      zoom: host.webContents?.getZoomFactor(),
      extraWindows: BaseWindow.getAllWindows().length - windowsBefore,
    }
    return {
      first,
      afterSwap,
      closing: closing.answer.ok,
      framed: framed.changed,
      picture: { ...pixelsOf(picture), shape: width / height },
      created,
      afterPicture,
      sizes,
      hidden,
      back,
      released,
      chat,
    }
  } finally {
    await host.close()
    window.destroy()
    foreign.close()
    allowed.close()
  }
}

function diskEvidence(): Record<string, unknown> {
  const files = listFiles(userDataPath)
  const leaked: string[] = []
  for (const file of files) {
    const path = join(userDataPath, file)
    if (file.endsWith("/") || statSync(path).size === 0) continue
    try {
      const bytes = readFileSync(path, "latin1")
      if (bytes.includes(COOKIE_VALUE) || bytes.includes(STORAGE_VALUE)) leaked.push(file)
    } catch (error) {
      throw new Error(`${file}: ${messageOf(error)}`)
    }
  }
  return {
    leaked,
    partitionDirectories: files.filter((file) => file.startsWith("Partitions")).slice(0, 5),
    fileCount: files.length,
  }
}

/**
 * The harness's own watchdog: a run that has not finished by now is a hang, and says so.
 *
 * Above every bound inside the run — two `HANDLER_TIMEOUT_MS` observations, each of which can end on
 * a call that spends the service's own default before answering — and below the spawning test's
 * `RUNNER_TIMEOUT_MS`, so the run itself reports what it was still waiting for before the test gives
 * up on the process.
 */
const timeout = setTimeout(() => {
  process.stdout.write(`[report] ${JSON.stringify({ failed: "the harness did not finish" })}\n`)
  app.exit(70)
}, 80_000)
timeout.unref()

app.whenReady().then(
  () => {
    void run()
      .then(async (report) => {
        const disk = diskEvidence()
        const clients = await clientProfilesEvidence()
        const navigation = await navigationEvidence()
        const dialogs = await dialogsEvidence().catch((error: unknown) => ({
          failed: messageOf(error),
        }))
        const floating = await floatingEvidence().catch((error: unknown) => ({
          failed: messageOf(error),
        }))
        const evidence = { ...report, disk, clients, navigation, dialogs, floating }
        process.stdout.write(`[report] ${JSON.stringify(evidence)}\n`)
        clearTimeout(timeout)
        app.exit(0)
      })
      .catch((error: unknown) => {
        process.stdout.write(`[report] ${JSON.stringify({ failed: messageOf(error) })}\n`)
        clearTimeout(timeout)
        app.exit(1)
      })
  },
  (error: unknown) => {
    process.stdout.write(`[report] ${JSON.stringify({ failed: messageOf(error) })}\n`)
    app.exit(1)
  },
)
