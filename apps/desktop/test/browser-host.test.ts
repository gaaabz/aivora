import { type ChildProcess, spawn } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { BrowserSnapshotNode } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { originOf } from "../src/browser-policy.ts"

/**
 * S5 a, S5 b, S7 A8 through the real thing: a spawned Electron main process drives
 * `createBrowserHost` and reports what it observed — the view it created, the flags it
 * carries, the partition it got, the navigations it refused, the cookie that did not
 * survive a close, and the page data that never reached the app's data dir.
 *
 * The harness is the repo's established pattern (`terminate.test.ts`): spawn a real
 * process, read the JSON it prints, assert on that, and kill it in teardown. Nothing
 * here mocks Electron or the network: both fixture origins are real loopback servers
 * serving real HTTP, and the foreign one's hit count is what proves a refused
 * navigation never left the app.
 */

const RUNNER = fileURLToPath(new URL("./fixtures/browser-host-runner.ts", import.meta.url))
const RUNNER_TIMEOUT_MS = 90_000
const require = createRequire(import.meta.url)

const children: ChildProcess[] = []
const scratchDirs: string[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
  // The scratch dirs are this test's own, outside the worktree: they go with it.
  await Promise.allSettled(
    scratchDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

/**
 * Linux: same choice `scripts/lib/stack.mjs` makes for the app, kept identical in
 * meaning — Chromium aborts when the SUID helper is not usable and unprivileged user
 * namespaces are blocked, which is the normal state of a dev install on Ubuntu 24.04.
 */
function electronSandboxArgs(): string[] {
  const read = (path: string): string | undefined => {
    try {
      return readFileSync(path, "utf8").trim()
    } catch {
      return undefined
    }
  }
  const helperUsable = (): boolean => {
    try {
      const helper = join(dirname(require("electron") as string), "chrome-sandbox")
      const stats = statSync(helper)
      return stats.uid === 0 && (stats.mode & 0o4000) !== 0
    } catch {
      return false
    }
  }
  const userNamespacesAllowed = (): boolean => {
    if (read("/proc/sys/kernel/apparmor_restrict_unprivileged_userns") === "1") return false
    if (read("/proc/sys/kernel/unprivileged_userns_clone") === "0") return false
    const maxNamespaces = read("/proc/sys/user/max_user_namespaces")
    if (maxNamespaces !== undefined && Number(maxNamespaces) <= 0) return false
    return true
  }

  if (process.platform !== "linux") return []
  if (helperUsable()) return []
  if (userNamespacesAllowed()) return ["--disable-setuid-sandbox"]
  return ["--no-sandbox"]
}

interface RunnerRun {
  readonly exit:
    | { readonly kind: "exit"; readonly code: number | null }
    | { readonly kind: "timeout" }
  readonly report: Record<string, unknown>
  readonly stderr: string
}

async function runBrowserHarness(): Promise<RunnerRun> {
  const electronBinary = require("electron") as string
  const dataDir = await mkdtemp(join(tmpdir(), "aivora-browser-host-"))
  scratchDirs.push(dataDir)
  const downloadsDir = await mkdtemp(join(tmpdir(), "aivora-browser-downloads-"))
  scratchDirs.push(downloadsDir)

  const child = spawn(electronBinary, [...electronSandboxArgs(), RUNNER], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    env: {
      ...process.env,
      AIVORA_BROWSER_TEST_USERDATA: dataDir,
      AIVORA_BROWSER_TEST_DOWNLOADS: downloadsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(child)

  let stdout = ""
  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk
  })
  let stderr = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk
  })

  const exit = await new Promise<RunnerRun["exit"]>((resolve) => {
    const timer = setTimeout(() => resolve({ kind: "timeout" }), RUNNER_TIMEOUT_MS)
    child.once("exit", (code) => {
      clearTimeout(timer)
      resolve({ kind: "exit", code })
    })
  })

  let report: Record<string, unknown> = {}
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("[report] ")) continue
    try {
      report = JSON.parse(line.slice("[report] ".length)) as Record<string, unknown>
    } catch {
      // A truncated line is not evidence; the assertions below fail on the empty report.
    }
  }

  return { exit, report, stderr: `${stderr}\n${stdout}`.slice(-4_000) }
}

describe("the four browser tools", () => {
  /** What a refusal looks like in the runner's report (it is `BrowserOperationRefusal`). */
  interface ReportedRefusal {
    readonly code: string
    readonly operation: string
    readonly message: string
    readonly url?: string
    readonly origin?: string
    readonly selector?: string
  }

  interface ReportedAnswer {
    readonly ok: boolean
    readonly result?: {
      readonly operation: string
      readonly url: string
      readonly text?: string
      readonly truncated?: boolean
    }
    readonly refusal?: ReportedRefusal
  }

  it("navigate, read, click, type and refuse through the live view, and never hang", async () => {
    const run = await runBrowserHarness()
    const context = () => JSON.stringify({ exit: run.exit, report: run.report, tail: run.stderr })
    expect(run.exit, context()).toEqual({ kind: "exit", code: 0 })

    const tools = run.report.tools as {
      notOpen: { answer: ReportedAnswer; elapsedMs: number }
      navigate: {
        answer: ReportedAnswer
        result: { url: string }
        url: string
        events: { kind: string; profile: string; url: string; origin?: string; reason?: string }[]
      }
      firstRead: { answer: ReportedAnswer; text: string; url: string }
      click: {
        answer: ReportedAnswer
        textAfter: string
        elapsedMs: number
        markerAtClickAnswer: string
        renderAtClickAnswer: string
        frameBeforeClick: string
        attempts: number
        trail: string[]
      }
      type: {
        answer: ReportedAnswer
        textAfter: string
        elapsedMs: number
        echoAtTypeAnswer: string
        attempts: number
        trail: string[]
      }
      missingClick: ReportedAnswer
      missingType: ReportedAnswer
      slowHandler: {
        answer: ReportedAnswer
        textAfter: string
        attempts: number
        trail: string[]
        handlerMs: number
      }
      foreignNavigate: {
        answer: ReportedAnswer
        urlAfter: string
        hitsBefore: Record<string, number>
        hitsAfter: Record<string, number>
        events: { kind: string; origin?: string; url: string }[]
      }
      foreignDocument: {
        answer: ReportedAnswer
        documentUrl: string
        hits: Record<string, number>
      }
      largeRead: {
        ok: boolean
        refusal?: ReportedRefusal
        transferredBytes: number
        truncated?: boolean
        startsWithMarker: boolean
        pageBytes: number
      }
      timeout: {
        open: ReportedAnswer
        answer: ReportedAnswer
        elapsedMs: number
        deadlineMs: number
      }
      afterTimeout: {
        click: { answer: ReportedAnswer; elapsedMs: number }
        type: { answer: ReportedAnswer; elapsedMs: number }
        document: { clicked: string; echo: string; field: string }
        stallMs: number
      }
    }
    expect(tools, context()).toBeDefined()

    const allowedOrigin = new URL(tools.navigate.url).origin
    const foreignOrigin = tools.foreignNavigate.answer.refusal?.origin ?? ""

    // (1) No surface, no hang: the answer is a refusal that says so, immediately.
    expect(tools.notOpen.answer.ok, context()).toBe(false)
    expect(tools.notOpen.answer.refusal?.code, context()).toBe("browser_unavailable")
    expect(tools.notOpen.answer.refusal?.message, context()).toContain("no browser is open")
    expect(tools.notOpen.elapsedMs, context()).toBeLessThan(2_000)

    // (2) navigate to an allowlisted origin opens the view, and the surface reports the navigation
    //     main forwards for §7's `webview.navigate` record.
    expect(tools.navigate.answer.ok, context()).toBe(true)
    expect(tools.navigate.result.url, context()).toBe(`${allowedOrigin}/`)
    expect(tools.navigate.url, context()).toBe(`${allowedOrigin}/`)
    const navigated = tools.navigate.events.find((event) => event.kind === "navigated")
    expect(navigated, context()).toBeDefined()
    expect(navigated?.url, context()).toBe(`${allowedOrigin}/`)
    expect(navigated?.profile, context()).toBe("aivora.browser.default")

    // (3) read_text reads the document really rendered in the view.
    expect(tools.firstRead.answer.ok, context()).toBe(true)
    expect(tools.firstRead.answer.result?.text, context()).toContain("aivora-fixture-marker")
    expect(tools.firstRead.url, context()).toBe(`${allowedOrigin}/`)

    // (4) click and type reach real elements, and the next read_text shows the change. Both
    //     handlers only run on a real event, so this is input that arrived, not a script call.
    expect(tools.click.answer.ok, context()).toBe(true)
    expect(tools.click.textAfter, context()).toContain("aivora-clicked-marker")
    expect(tools.type.answer.ok, context()).toBe(true)
    expect(tools.type.textAfter, context()).toContain("typed:aivora-typed-text")

    // (5) A selector the page does not have is a refusal, not a silent success.
    expect(tools.missingClick.refusal?.code, context()).toBe("element_not_found")
    expect(tools.missingType.refusal?.code, context()).toBe("element_not_found")

    // (5b) The click's answer means its input event was dispatched, and the page's handler is the
    //      page's own later task — ack'd ahead of the DOM dispatch, so even the read right after an
    //      `ok` click can come first. Here the handler runs a full second later, on purpose: the
    //      text below can only carry the marker if the observation kept reading past a readable
    //      read that did not have it yet. Stopping at the first `ok` read fails this every time.
    expect(tools.slowHandler.answer.ok, context()).toBe(true)
    expect(tools.slowHandler.textAfter, context()).toContain("aivora-clicked-marker")

    // (6) A foreign origin is refused by the policy inside main, with the origin named, the page
    //     left where it was, and the server never asked for it.
    const foreignRefusal = tools.foreignNavigate.answer.refusal
    expect(tools.foreignNavigate.answer.ok, context()).toBe(false)
    expect(foreignRefusal?.code, context()).toBe("origin_not_allowed")
    expect(foreignRefusal?.origin, context()).toBe(foreignOrigin)
    expect(foreignRefusal?.message, context()).toContain(foreignOrigin)
    expect(tools.foreignNavigate.urlAfter, context()).toBe(`${allowedOrigin}/`)
    expect(tools.foreignNavigate.hitsAfter, context()).toEqual(tools.foreignNavigate.hitsBefore)
    const refusedEvent = tools.foreignNavigate.events.find((event) => event.kind === "refused")
    expect(refusedEvent?.origin, context()).toBe(foreignOrigin)

    // (7) A document the allowlist never admitted cannot be read, even when the view was pushed
    //     onto it directly: the tools check the document before they touch it.
    expect(tools.foreignDocument.answer.ok, context()).toBe(false)
    expect(tools.foreignDocument.answer.refusal?.code, context()).toBe("document_not_allowed")
    expect(tools.foreignDocument.answer.refusal?.message, context()).toContain(foreignOrigin)
    // …and the request itself was still cancelled: the foreign server never served it.
    expect(tools.foreignDocument.hits["/directly"], context()).toBeUndefined()

    // (7b) A page far larger than one read may transfer: the text is cut where it is produced, so
    //      what crosses the channel stays inside the bound, and the cut is visible in the answer
    //      rather than silent. 64 KiB is that bound (`MAX_PAGE_TEXT_BYTES` in
    //      `src/browser-service.ts`); the page rendered here is more than ten times it.
    const LARGE_READ_BOUND_BYTES = 65_536
    expect(tools.largeRead.pageBytes, context()).toBeGreaterThan(LARGE_READ_BOUND_BYTES * 10)
    expect(tools.largeRead.ok, context()).toBe(true)
    expect(tools.largeRead.transferredBytes, context()).toBeLessThanOrEqual(LARGE_READ_BOUND_BYTES)
    expect(tools.largeRead.truncated, context()).toBe(true)
    // The text that did cross is the page's own, from its first line.
    expect(tools.largeRead.startsWithMarker, context()).toBe(true)
    // The page in front of it was small, and its read said so: the flag is not a constant.
    expect(tools.firstRead.answer.result?.truncated, context()).toBe(false)

    // (8) A page that stopped answering produces a refusal at the deadline, not a hang.
    expect(tools.timeout.open.ok, context()).toBe(true)
    expect(tools.timeout.answer.ok, context()).toBe(false)
    expect(tools.timeout.answer.refusal?.code, context()).toBe("timeout")
    expect(tools.timeout.answer.refusal?.message, context()).toContain(
      `${tools.timeout.deadlineMs}ms`,
    )
    expect(tools.timeout.elapsedMs, context()).toBeGreaterThanOrEqual(tools.timeout.deadlineMs - 1)
    expect(tools.timeout.elapsedMs, context()).toBeLessThan(5_000)

    // (9) A call the deadline answered leaves nothing behind (R4-side-effects-after-timeout): the
    //     page was stalled past the deadline for both calls, it recovered afterwards, and neither
    //     the click nor the text reached the document. What the caller was told had timed out must
    //     not arrive late — the audit already recorded it as denied.
    expect(tools.afterTimeout.click.answer.ok, context()).toBe(false)
    expect(tools.afterTimeout.click.answer.refusal?.code, context()).toBe("timeout")
    expect(tools.afterTimeout.type.answer.ok, context()).toBe(false)
    expect(tools.afterTimeout.type.answer.refusal?.code, context()).toBe("timeout")
    // Both answers came at the deadline, well before the page could answer again.
    for (const call of [tools.afterTimeout.click, tools.afterTimeout.type]) {
      expect(call.elapsedMs, context()).toBeLessThan(tools.afterTimeout.stallMs)
    }
    expect(tools.afterTimeout.document, context()).toEqual({
      clicked: "untouched",
      echo: "",
      field: "",
    })
  }, 120_000)
})

describe("the embedded browser host", () => {
  it("opens a sandboxed view on its own partition, refuses everything else, and keeps nothing", async () => {
    const run = await runBrowserHarness()
    const report = run.report
    const context = () => JSON.stringify({ exit: run.exit, report, tail: run.stderr })

    expect(run.exit, context()).toEqual({ kind: "exit", code: 0 })

    // (1) Nothing opens for a URL outside the allowlist; the refusal names the origin.
    const firstOpen = report.firstOpen as {
      ok: boolean
      refusal: { reason: string; origin?: string; message: string }
      isOpen: boolean
      partition?: string
      foreignHits: Record<string, number>
    }
    expect(firstOpen.ok, context()).toBe(false)
    expect(firstOpen.refusal.reason, context()).toBe("origin_not_allowed")
    expect(firstOpen.refusal.message, context()).toContain(firstOpen.refusal.origin ?? "")
    expect(firstOpen.isOpen, context()).toBe(false)
    expect(firstOpen.partition, context()).toBeUndefined()
    expect(Object.keys(firstOpen.foreignHits), context()).toEqual([])

    // (2) The view exists, docked in the window, with the posture S5 b states.
    const opened = report.opened as {
      ok: boolean
      isOpen: boolean
      partition: string
      childViews: number
      prefs: Record<string, unknown>
      sessionIsPartitionSession: boolean
      sessionIsAppSession: boolean
      storagePath: string | null
      page: Record<string, string>
      text: string
      url: string
    }
    expect(opened.ok, context()).toBe(true)
    expect(opened.isOpen, context()).toBe(true)
    expect(opened.partition, context()).toMatch(/^aivora-browser-[a-z0-9._-]+$/)
    expect(opened.partition, context()).not.toMatch(/^persist:/)
    expect(opened.childViews, context()).toBe(1)
    expect(opened.prefs, context()).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    })
    // No preload script at all: the key is absent, so no bridge exists to hand one in.
    expect("preload" in opened.prefs, context()).toBe(false)
    expect(opened.sessionIsPartitionSession, context()).toBe(true)
    expect(opened.sessionIsAppSession, context()).toBe(false)
    // An in-memory partition: Chromium gives it no storage directory at all.
    expect(opened.storagePath ?? "", context()).toBe("")
    // The hosted page itself reports no Node, no preload bridge.
    expect(opened.page, context()).toEqual({
      require: "undefined",
      process: "undefined",
      aivora: "undefined",
      module: "undefined",
    })
    // The allowed navigation really rendered the fixture.
    expect(opened.text, context()).toBe("aivora-fixture-marker")
    expect(opened.url, context()).toContain("/")

    // (3) Every navigation to the foreign origin is refused, and it is never fetched.
    const blocked = report.blocked as {
      open: { ok: boolean; refusal: { reason: string; origin?: string; message: string } }
      link: string
      script: string
      redirect: { ok: boolean; refusal: { reason: string; origin?: string; message: string } }
      urlAfterRedirect: string
      foreignHits: Record<string, number>
    }
    for (const refusal of [blocked.open, blocked.redirect]) {
      expect(refusal.ok, context()).toBe(false)
      expect(refusal.refusal.reason, context()).toBe("origin_not_allowed")
      expect(refusal.refusal.message, context()).toContain(refusal.refusal.origin ?? "")
    }
    // A refused navigation leaves the page where it was: no link, no script, no redirect.
    expect(blocked.link, context()).not.toContain("linked")
    expect(blocked.script, context()).not.toContain("jsloc")
    expect(blocked.urlAfterRedirect, context()).not.toContain("redirected")
    // The refusal happens before the request: the foreign server saw nothing.
    expect(Object.keys(blocked.foreignHits), context()).toEqual([])

    // (3b) The allowlist governs every frame document, not only the main one: the foreign
    // frame was refused with the origin named — the same event a main-frame refusal
    // produces — no frame in the view carries an off-list document, and the foreign server
    // was never asked for it. The allowed frame nested in the same page still loads, so the
    // rule is not "no frames at all".
    const allowedOrigin = new URL(opened.url).origin
    const frames = report.frames as {
      ok: boolean
      url: string
      frames: { url: string; documentUrl: string | null }[]
      offList: string[]
      allowedFrameText: string | null
      foreignOrigin: string
      foreignFrameHits: number
      foreignImageHits: number
      foreignPaths: string[]
      refusals: { reason: string; url: string; origin?: string; message: string }[]
    }
    expect(frames.ok, context()).toBe(true)
    expect(frames.url, context()).toBe(`${allowedOrigin}/frames`)
    // An allowlisted sub-frame still loads: nested in the allowed page, on the allowed origin.
    expect(
      frames.frames.find((frame) => frame.url === `${allowedOrigin}/inner`)?.documentUrl,
      context(),
    ).toBe(`${allowedOrigin}/inner`)
    expect(frames.allowedFrameText, context()).toContain("aivora-inner-frame-marker")
    // The foreign frame document was refused, and the refusal names the blocked origin.
    const frameRefusal = frames.refusals.find((event) => event.reason === "origin_not_allowed")
    expect(frameRefusal, context()).toBeDefined()
    expect(frameRefusal?.origin, context()).toBe(frames.foreignOrigin)
    expect(frameRefusal?.message, context()).toContain(frames.foreignOrigin)
    expect(frameRefusal?.url, context()).toContain("/frame-doc")
    // The frame that wanted it committed no document of its own — Chromium's internal
    // error page is what a refused frame falls back to — so nothing from that origin is
    // rendered inside the view.
    const foreignFrame = frames.frames.find(
      (frame) => frame.url === `${frames.foreignOrigin}/frame-doc`,
    )
    expect(foreignFrame, context()).toBeDefined()
    expect(originOf(foreignFrame?.documentUrl ?? ""), context()).toBeUndefined()
    // No frame in the view holds a document from another origin.
    expect(frames.offList, context()).toEqual([])
    // The refusal happened before the request left: the foreign server saw zero frame hits.
    expect(frames.foreignFrameHits, context()).toBe(0)
    //…and it did serve the page's passive sub-resource from that same origin, because the
    //allowlist governs documents: the images, fonts and `fetch` of an allowed page are not
    //navigations and stay allowed (S5 b).
    expect(frames.foreignImageHits, context()).toBe(1)
    expect(frames.foreignPaths, context()).toEqual(["/pixel.png"])

    // (4) Downloads and permissions are not granted.
    const denied = report.denied as {
      notification: string
      downloads: string[]
      popupRefused: boolean
      childViewsAfterPopup: number
    }
    expect(denied.notification, context()).toBe("denied")
    expect(denied.downloads, context()).toEqual([])
    expect(denied.popupRefused, context()).toBe(true)
    expect(denied.childViewsAfterPopup, context()).toBe(1)

    // (5) The cookie and the localStorage entry are real, then die with the view.
    const beforeClose = report.beforeClose as {
      partition: string
      cookies: number
      localStorage: string
    }
    expect(beforeClose.cookies, context()).toBe(1)
    expect(beforeClose.localStorage, context()).toBe("localstorage-value-7b3c")

    const closed = report.closed as {
      isOpen: boolean
      webContentsDestroyed: boolean
      childViews: number
      cookiesLeftInClosedSession: number
      closedSessionStoragePath: string | null
    }
    expect(closed.isOpen, context()).toBe(false)
    expect(closed.webContentsDestroyed, context()).toBe(true)
    expect(closed.childViews, context()).toBe(0)
    expect(closed.cookiesLeftInClosedSession, context()).toBe(0)
    expect(closed.closedSessionStoragePath ?? "", context()).toBe("")

    // (6) Reopening gets a fresh partition: no cookie, no storage, nothing resumed.
    const reopened = report.reopened as {
      ok: boolean
      partition: string
      samePartition: boolean
      cookies: number
      localStorage: string | null
    }
    expect(reopened.ok, context()).toBe(true)
    expect(reopened.samePartition, context()).toBe(false)
    expect(reopened.cookies, context()).toBe(0)
    expect(reopened.localStorage, context()).toBeNull()

    // (7) Closing the window destroys the view too.
    const windowClosed = report.windowClosed as {
      webContentsDestroyed: boolean
      isOpen: boolean
    }
    expect(windowClosed.webContentsDestroyed, context()).toBe(true)
    expect(windowClosed.isOpen, context()).toBe(false)

    // (8) Nothing the page stored reached the app's data dir.
    const disk = report.disk as {
      leaked: string[]
      partitionDirectories: string[]
      fileCount: number
    }
    expect(disk.leaked, context()).toEqual([])
    expect(disk.partitionDirectories, context()).toEqual([])

    const clients = report.clients as {
      partitionA: string
      partitionB: string
      events: string
    }
    expect(clients, context()).toMatchObject({
      popup: { opened: 1, otherOpened: 0, sameSession: true, signInOpen: true },
      windowsAfterSwitch: 0,
      cookiesB: 0,
      childViews: 1,
      cookiesAfterReopen: 1,
      deleted: {
        ok: true,
        profile: { metaEnabled: false, tiktokEnabled: false, restartNeeded: true },
      },
      cookiesAfterDelete: 0,
      isOpenAfterDelete: false,
    })
    expect(clients.partitionA, context()).toMatch(/^persist:/)
    expect(clients.partitionB, context()).toMatch(/^persist:/)
    expect(clients.partitionA, context()).not.toBe(clients.partitionB)
    expect(clients.events, context()).not.toContain("secret-in-")

    interface Navigated {
      readonly ok: boolean
      readonly url?: string
      readonly refusal?: { readonly message: string }
    }
    const navigation = report.navigation as {
      first: Navigated
      loadingBefore: boolean
      order: string[]
      second: Navigated
      together: Navigated[]
      urlAfterTogether: string
      broken: Navigated
      closed: Navigated[]
      isOpenAfterClose: boolean
    }
    expect(navigation.first.ok, context()).toBe(true)
    expect(navigation.loadingBefore, context()).toBe(true)
    expect(navigation.order, context()).toEqual(["stop", "start"])
    expect(navigation.second.ok, context()).toBe(true)
    expect(
      navigation.together.map(({ ok }) => ok),
      context(),
    ).toEqual([false, false, true])
    for (const replaced of navigation.together.slice(0, 2)) {
      expect(replaced.refusal?.message, context()).toContain("ERR_ABORTED")
    }
    expect(navigation.urlAfterTogether, context()).toBe(navigation.together[2]?.url)
    expect(navigation.urlAfterTogether, context()).toMatch(/\/newest$/)
    expect(navigation.broken.ok, context()).toBe(false)
    expect(navigation.broken.refusal?.message, context()).toMatch(
      /ERR_(EMPTY_RESPONSE|CONNECTION_RESET)/,
    )
    expect(
      navigation.closed.map(({ ok }) => ok),
      context(),
    ).toEqual([false, false])
    expect(navigation.isOpenAfterClose, context()).toBe(false)

    const dialogs = report.dialogs as {
      nodes?: BrowserSnapshotNode[]
      foreignOrigin?: string
      origin?: string
      covered?: { refusal?: { code: string; message: string } }
    }
    const listed = (name = "") => dialogs.nodes?.find((node) => node.name === name)
    expect
      .soft(
        {
          ...dialogs,
          covered: dialogs.covered?.refusal,
          notice: listed("Aviso"),
          close: listed("Cerrar"),
          behind: listed("Crear"),
          framed: listed("Novedades"),
          later: listed("Ahora no"),
          foreign: listed(dialogs.foreignOrigin),
        },
        JSON.stringify(dialogs),
      )
      .toMatchObject({
        notice: { role: "alertdialog", states: ["modal"], dialog: 1 },
        close: { role: "button", dialog: 1 },
        behind: { role: "button", blocked: true },
        framed: { role: "dialog", dialog: 2 },
        later: { role: "button", dialog: 2 },
        foreign: { role: "frame" },
        covered: {
          code: "element_not_found",
          message: expect.stringContaining('alertdialog "Aviso"'),
        },
        closed: true,
        created: { changed: true },
        postponed: { changed: true },
        alerted: { changed: true, answered: [{ type: "alert", message: "Hola" }] },
        confirmed: { changed: true, answered: [{ type: "confirm", message: "¿Seguir?" }] },
        shot: { jpeg: true, captureId: 1, sizeMatches: true, drawn: true },
        after: { visible: false, views: 1, extraWindows: 0 },
        points: ["Creado", "Pospuesto", "nothing"],
        signIn: ["sign_in_open", "sign_in_open"],
        held: { changed: true },
        stayed: {
          code: "load_failed",
          url: `${dialogs.origin}/dialogs`,
          answered: [{ type: "beforeunload" }],
        },
        listeners: 0,
      })

    const place = { x: 20, y: 20, width: 320, height: 200 }
    const whole = "1280x800"
    expect.soft(report.floating, JSON.stringify(report.floating)).toEqual({
      first: { size: whole, view: place },
      afterSwap: whole,
      closing: true,
      framed: true,
      picture: { sizeMatches: true, drawn: true, shape: 1.6 },
      created: true,
      afterPicture: place,
      sizes: [
        { size: whole, view: { ...place, width: 240, height: 150 } },
        { size: whole, view: { ...place, width: 560, height: 350 } },
        { size: whole, view: { ...place, width: 880, height: 550 } },
      ],
      hidden: { view: "away", size: whole, held: true, drawn: true },
      back: { size: whole, view: place },
      released: "320x200",
      chat: { size: "320x200", zoom: 1, extraWindows: 0 },
    })

    // (8b) S5 a: the window-chrome surface, driven through the real host. The properties that need
    //      a real window are the ones asserted here — one child view however many times it is asked,
    //      a status that reads the live view, and a refusal that never reached the foreign server.
    interface OpenOutcome {
      readonly ok: boolean
      readonly status?: { readonly open: boolean; readonly url?: string }
      readonly refusal?: {
        readonly code: string
        readonly message: string
        readonly origin?: string
      }
    }
    const surface = report.surface as {
      statusWhileOpen: { open: boolean; url?: string }
      secondOpenWhileOpen: OpenOutcome
      childViewsWhileOpen: number
      pageUrlWhileOpen: string
      closeOutcomes: string[]
      statusAfterClose: { open: boolean; url?: string }
      childViewsAfterClose: number
      foreignOpen: OpenOutcome
      childViewsAfterForeignOpen: number
      isOpenAfterForeignOpen: boolean
      foreignHitsBefore: Record<string, number>
      foreignHitsAfter: Record<string, number>
      noStartPage: OpenOutcome
      startPageOpen: OpenOutcome
      statusAfterStartPage: { open: boolean; url?: string }
      childViewsAfterStartPage: number
      urlAfterStartPage: string
      secondOpenAfterStart: OpenOutcome
      childViewsAfterSecondOpen: number
      urlAfterSecondOpen: string
    }
    const foreignOrigin = frames.foreignOrigin

    // A view opened by main's launch path is reported as open, with no URL: the surface reports the
    // URL it opened, and it opened none.
    expect(surface.statusWhileOpen, context()).toEqual({ open: true })
    // Asked to open a second view while one is open: refused, and still one child view.
    expect(surface.secondOpenWhileOpen.ok, context()).toBe(false)
    expect(surface.secondOpenWhileOpen.refusal?.code, context()).toBe("already_open")
    expect(surface.childViewsWhileOpen, context()).toBe(1)
    expect(surface.pageUrlWhileOpen, context()).toBe(opened.url)

    // Closing twice is safe, and the status follows the view rather than the request.
    expect(surface.closeOutcomes, context()).toEqual(["1:resolved", "2:resolved"])
    expect(surface.statusAfterClose, context()).toEqual({ open: false })
    expect(surface.childViewsAfterClose, context()).toBe(0)

    // A URL the allowlist does not cover is refused with the origin named, opens no view, and is
    // never requested from the foreign server.
    expect(surface.foreignOpen.ok, context()).toBe(false)
    expect(surface.foreignOpen.refusal?.code, context()).toBe("origin_not_allowed")
    expect(surface.foreignOpen.refusal?.origin, context()).toBe(foreignOrigin)
    expect(surface.foreignOpen.refusal?.message, context()).toContain(foreignOrigin)
    expect(surface.isOpenAfterForeignOpen, context()).toBe(false)
    expect(surface.childViewsAfterForeignOpen, context()).toBe(0)
    expect(surface.foreignHitsAfter, context()).toEqual(surface.foreignHitsBefore)

    // No URL and no start page: a refusal that says so, not silence.
    expect(surface.noStartPage.ok, context()).toBe(false)
    expect(surface.noStartPage.refusal?.code, context()).toBe("no_start_page")
    expect(surface.noStartPage.refusal?.message, context()).toContain("AIVORA_BROWSER_URL")

    // No URL and a start page: it opens there, the status reports that URL, one child view.
    expect(surface.startPageOpen.ok, context()).toBe(true)
    expect(surface.statusAfterStartPage, context()).toEqual({
      open: true,
      url: `${allowedOrigin}/start`,
    })
    expect(surface.childViewsAfterStartPage, context()).toBe(1)
    expect(surface.urlAfterStartPage, context()).toBe(`${allowedOrigin}/start`)

    // A second open from the same place is refused and moves nothing: one view, same document.
    expect(surface.secondOpenAfterStart.ok, context()).toBe(false)
    expect(surface.secondOpenAfterStart.refusal?.code, context()).toBe("already_open")
    expect(surface.childViewsAfterSecondOpen, context()).toBe(1)
    expect(surface.urlAfterSecondOpen, context()).toBe(`${allowedOrigin}/start`)

    // The refusals were observed as events, not silently swallowed.
    const events = report.events as {
      type: string
      reason?: string
      origin?: string
      message?: string
    }[]
    const refusals = events.filter((event) => event.type === "refused")
    expect(refusals.length, context()).toBeGreaterThanOrEqual(5)
    for (const refusal of refusals) {
      expect(refusal.message, context()).toBeTruthy()
    }
    expect(
      refusals.some((event) => event.reason === "permission_not_granted"),
      context(),
    ).toBe(true)
    expect(
      refusals.some((event) => event.reason === "download_not_granted"),
      context(),
    ).toBe(true)
    // Opening and closing are recorded with the profile, which is what the audit needs.
    expect(
      events.find((event) => event.type === "opened"),
      context(),
    ).toMatchObject({ type: "opened", partition: opened.partition })
    expect(
      events.filter((event) => event.type === "navigated").length,
      context(),
    ).toBeGreaterThanOrEqual(2)
    expect(
      events.find((event) => event.type === "closed"),
      context(),
    ).toMatchObject({ type: "closed", partition: beforeClose.partition })
  }, 120_000)
})
