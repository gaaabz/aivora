import { mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { app, BrowserWindow } from "electron"
import { createAuditLog } from "../../apps/backend/src/audit-log.ts"
import { createBrowserChannel } from "../../apps/backend/src/browser-channel.ts"
import { createBrowserTools } from "../../apps/backend/src/browser-tools.ts"
import { createCapabilityRegistry } from "../../apps/backend/src/capability-registry.ts"
import { createBrowserHost } from "../../apps/desktop/src/browser-host.ts"
import {
  DEFAULT_BROWSER_PROFILE_ID,
  parseAllowedOrigins,
} from "../../apps/desktop/src/browser-policy.ts"
import { createBrowserService } from "../../apps/desktop/src/browser-service.ts"

/**
 * The browser lane of the T14 acceptance run: S7 A5's request path and S7 A8, driven through the
 * real embedded browser in a real Electron process.
 *
 * It runs as Electron's main entry, bundled beforehand by `scripts/agency-acceptance.mjs`.
 * Everything it decides is decided by the product's own modules: `browser-host.ts` hosts the view
 * and holds the allowlist, `browser-service.ts` serves the four operations, `browser-channel.ts`
 * carries them and writes §7's records, and `browser-tools.ts` is what an agent calls. This file
 * only sets a scene — two loopback servers with fixture pages — and reports what it observed.
 *
 * The one seam it bridges is the fork IPC channel: in the product the backend and main are two
 * processes and the channel is `process.send`. Here both ends are in this process, so the port
 * hands each `browser.call` to the service and delivers what the service posts back, which is
 * exactly what the fork channel carries. Nothing else is reimplemented.
 *
 * The report is one `[report] {json}` line on stdout, the repo's established way for a spawned
 * Electron run to hand its evidence back (`apps/desktop/test/fixtures/browser-host-runner.ts`).
 */

const MARKER = "aivora-acceptance-marker"
const COOKIE_NAME = "aivora_acceptance_cookie"
const COOKIE_VALUE = "cookie-value-51ad"
/** How long this run's own frame tree needs to settle after the frames page navigates. */
const FRAME_SETTLE_MS = 1_500

const scratch = process.env.AIVORA_AGENCY_SCRATCH
if (scratch === undefined || scratch.length === 0) {
  process.stderr.write("agency-browser-runner: AIVORA_AGENCY_SCRATCH is required\n")
  process.exit(2)
}

// Before `ready`: this run's data directory is its own, so nothing it writes outlives it and the
// owner's real profile is never touched.
const userData = `${scratch}/userdata`
const downloads = `${scratch}/downloads`
mkdirSync(userData, { recursive: true })
mkdirSync(downloads, { recursive: true })
app.setPath("userData", userData)
app.setPath("downloads", downloads)

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** The page an agent may read: a marker and a line of prose, and nothing an agent could drive. */
function fixturePage() {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER}</h1>
    <p id="body">the fixture page the acceptance run reads</p>
  </body></html>`
}

/**
 * The allowed page that embeds a frame document on its own origin and one on the foreign origin,
 * next to a passive image on the foreign origin. A8's last clause is about exactly this: the
 * frame's document must never be asked for, and the image — not a document — must still load.
 */
function framesPage(foreignOrigin) {
  return `<!doctype html><html><body>
    <h1 id="marker">${MARKER}</h1>
    <iframe id="inner" src="/inner"></iframe>
    <iframe id="foreign" src="${foreignOrigin}/frame-doc"></iframe>
    <img id="pixel" src="${foreignOrigin}/pixel.png" alt="">
  </body></html>`
}

function innerFramePage() {
  return `<!doctype html><html><body><p id="inner">aivora-inner-frame</p></body></html>`
}

function listen(server, hits) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        reject(new Error("a fixture server did not bind a port"))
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

/** The allowlisted origin: the fixture page, the frames page and its inner frame, with hit counts. */
function serveAllowed(foreignOrigin) {
  const hits = {}
  const server = createServer((request, response) => {
    const path = request.url ?? "/"
    hits[path] = (hits[path] ?? 0) + 1
    response.setHeader("content-type", "text/html")
    if (path === "/frames") {
      response.end(framesPage(foreignOrigin))
      return
    }
    if (path === "/inner") {
      response.end(innerFramePage())
      return
    }
    response.end(fixturePage())
  })
  return listen(server, hits)
}

/** The origin nothing may load as a document: its hit count is the evidence. */
function serveForeign() {
  const hits = {}
  const server = createServer((request, response) => {
    const path = request.url ?? "/"
    hits[path] = (hits[path] ?? 0) + 1
    if (path === "/pixel.png") {
      // A real 1x1 PNG: the page's own <img> is a passive sub-resource, never a document.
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

function callOf(outcome) {
  if (!outcome.ok) {
    return {
      ok: false,
      code: outcome.refusal.code,
      status: outcome.refusal.status,
      field: outcome.refusal.field,
      message: outcome.refusal.message,
    }
  }
  const result = outcome.result
  return {
    ok: true,
    tool: result.tool,
    operation: result.operation,
    // A read answers the document it read inside `page`; the other three answer the url directly.
    url: result.url ?? result.page?.url,
    ...(result.page === undefined
      ? {}
      : {
          trust: result.page.trust,
          source: result.page.source,
          truncated: result.page.truncated,
          text: result.page.text,
        }),
  }
}

async function run() {
  const report = {}
  const foreign = await serveForeign()
  const allowed = await serveAllowed(foreign.origin)
  const parsed = parseAllowedOrigins([allowed.origin])
  report.declaredOrigins = { origins: parsed.origins, rejected: parsed.rejected }

  const audit = createAuditLog()
  const events = []
  /** The channel's other end: what main's `post` delivers to the backend's `onMessage`. */
  const listeners = new Set()
  let service

  const port = {
    get connected() {
      return true
    },
    send(message, onWriteFailed) {
      // One call in, one answer out: the service posts `browser.result`, and the channel is handed
      // it the way the fork channel would hand it over.
      void service.handle(message).catch((error) => onWriteFailed?.(error))
    },
    onMessage(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }

  const window = new BrowserWindow({ width: 1024, height: 768, show: false })
  const host = createBrowserHost({
    window,
    allowedOrigins: parsed.origins,
    profileId: DEFAULT_BROWSER_PROFILE_ID,
    onEvent: (event) => {
      events.push(event)
      // §7's audit lives on the backend's side of the channel: this is main forwarding what the
      // surface did, the same call `apps/desktop/src/main.ts` makes in the product.
      service?.forward(event)
    },
  })
  service = createBrowserService({
    host: () => host,
    post: (message) => {
      for (const listener of [...listeners]) listener(message)
    },
  })

  const channel = createBrowserChannel({ port, audit })
  const tools = createBrowserTools({ audit, channel, grant: browserGrant(allowed.origin) })

  try {
    // ── A5's request path: a tool call navigates, and the read answers the page's own text ────
    const navigated = await tools.call({
      tool: "aivora.tool.browser.navigate",
      arguments: { url: `${allowed.origin}/` },
    })
    const read = await tools.call({ tool: "aivora.tool.browser.read-text", arguments: {} })

    report.a5 = {
      marker: MARKER,
      navigate: callOf(navigated),
      read: callOf(read),
      navigations: audit
        .records()
        .filter((record) => record.event === "webview.navigate")
        .map((record) => ({ event: record.event, profile: record.profile, url: record.url })),
      toolCalls: audit
        .records()
        .filter((record) => record.event === "tool.call")
        .map((record) => ({
          tool: record.tool,
          result: record.result,
          reason: record.reason,
          argumentsDigest: record.argumentsDigest,
        })),
    }

    // ── A8, first half: the page's own storage, close, reopen, nothing survives ───────────────
    const contents = host.webContents
    if (contents === undefined) throw new Error("nothing was opened to set a cookie on")
    await contents.session.cookies.set({
      url: allowed.origin,
      name: COOKIE_NAME,
      value: COOKIE_VALUE,
    })
    // The session is captured before the close: closing destroys the view, and a destroyed
    // `webContents` no longer answers for the session it was using.
    const closedSession = contents.session
    const cookiesBefore = (await closedSession.cookies.get({ url: allowed.origin })).length
    const partition = host.partition
    await host.close()
    const cookiesInClosedSession = (await closedSession.cookies.get({ url: allowed.origin })).length
    const reopened = await host.open(`${allowed.origin}/`)
    const reopenedContents = host.webContents
    if (reopenedContents === undefined) throw new Error("the reopen created no web contents")
    const cookiesAfter = (await reopenedContents.session.cookies.get({ url: allowed.origin }))
      .length

    report.a8Storage = {
      cookieName: COOKIE_NAME,
      partition,
      cookiesBefore,
      cookiesInClosedSession,
      reopenedPartition: host.partition,
      cookiesAfter,
      reopened: { ok: reopened.ok, url: reopenedContents.getURL() },
    }

    // ── A8, second half: a foreign origin is refused, named, and never asked for ──────────────
    const foreignBefore = { ...foreign.hits }
    const foreignNavigate = await tools.call({
      tool: "aivora.tool.browser.navigate",
      arguments: { url: `${foreign.origin}/refused` },
    })
    const foreignAfter = { ...foreign.hits }
    const urlAfterRefusal = host.webContents?.getURL() ?? ""

    // …and the frame document case: the same foreign origin, embedded by an allowed page.
    await tools.call({
      tool: "aivora.tool.browser.navigate",
      arguments: { url: `${allowed.origin}/frames` },
    })
    await delay(FRAME_SETTLE_MS)

    report.a8Refusals = {
      foreignOrigin: foreign.origin,
      navigate: callOf(foreignNavigate),
      urlAfterRefusal,
      foreignHitsBefore: foreignBefore,
      foreignHitsAfter: foreignAfter,
      foreignFrameDocHits: foreign.hits["/frame-doc"] ?? 0,
      foreignImageHits: foreign.hits["/pixel.png"] ?? 0,
      refusals: audit
        .records()
        .filter((record) => record.event === "webview.refused")
        .map((record) => ({ url: record.url, origin: record.origin, reason: record.reason })),
      urlAfterFrames: host.webContents?.getURL() ?? "",
    }
  } finally {
    await host.close().catch(() => {})
    foreign.close()
    allowed.close()
  }

  return report
}

/**
 * The four browser tools, granted what §1.2 says an agent driving the embedded browser holds:
 * `ui` for the surface, `net.hosts` for the host a navigation reaches, and `agent.context` for the
 * page text it may read into one.
 */
function browserGrant(allowedOrigin) {
  const integrity = {
    sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    publisher: "aivora.publisher.acceptance",
  }
  const registered = createCapabilityRegistry().register({
    id: "aivora.worker.research.browser",
    version: "1.0.0",
    kind: "tool",
    runtime: "node",
    entrypoint: "tools/browser.js",
    permissions: {
      ui: true,
      "net.hosts": [new URL(allowedOrigin).hostname],
      "agent.context": { maxBytes: 1_000_000 },
    },
    integrity,
    minHarnessVersion: "0.1.0",
    platforms: { "linux-x64": { artifact: "tools/browser.js", integrity } },
    updates: { channel: "pinned", feedId: "aivora.feed.acceptance" },
  })
  if (!registered.ok) {
    throw new Error(`the browser capability was refused: ${registered.refusal.message}`)
  }
  return {
    capability: registered.capability,
    tools: [
      "aivora.tool.browser.navigate",
      "aivora.tool.browser.read-text",
      "aivora.tool.browser.click",
      "aivora.tool.browser.type",
    ],
  }
}

const timeout = setTimeout(() => {
  process.stdout.write(
    `[report] ${JSON.stringify({ failed: "the browser lane did not finish" })}\n`,
  )
  app.exit(70)
}, 90_000)
timeout.unref()

app.whenReady().then(
  () => {
    void run()
      .then((report) => {
        process.stdout.write(`[report] ${JSON.stringify(report)}\n`)
        clearTimeout(timeout)
        app.exit(0)
      })
      .catch((error) => {
        process.stdout.write(`[report] ${JSON.stringify({ failed: messageOf(error) })}\n`)
        clearTimeout(timeout)
        app.exit(1)
      })
  },
  (error) => {
    process.stdout.write(`[report] ${JSON.stringify({ failed: messageOf(error) })}\n`)
    app.exit(1)
  },
)
