import type { BrowserOpenOutcome } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import type { BrowserOpenResult } from "../src/browser-host.ts"
import { checkNavigation, createOriginAllowlist } from "../src/browser-policy.ts"
import { type BrowserSurfaceHost, createBrowserSurface } from "../src/browser-surface.ts"

/**
 * S5 a, the window-chrome path: the handler main serves for the button, proved against the same
 * policy the live host applies rather than against a re-description of it.
 *
 * `createBrowserSurface` is the layer between one renderer request and the real `BrowserHost`.
 * The fake below is that host's shape — `isOpen`, `open`, `close` — and its refusals come from
 * the real `checkNavigation` over a real `createOriginAllowlist`, so what is proved here is the
 * surface's own decisions: refuse a second open instead of stacking a view, refuse a URL the
 * allowlist does not cover with a refusal the caller can act on, close idempotently, and report a
 * status that is a fact about the view rather than a memory of the click.
 */

const ALLOWED = "http://127.0.0.1:4401"
const FOREIGN = "http://127.0.0.1:4402"

interface FakeHost {
  readonly host: BrowserSurfaceHost
  /** How many child views were created: one successful open is one view, never two. */
  views(): number
  /** The document the view is on, or nothing when it is closed. */
  url(): string | undefined
}

/**
 * The host as `browser-host.ts` presents it to the surface: the allowlist check is the real one,
 * so a URL this fake admits is a URL the live host admits.
 */
function fakeHost(origins: readonly string[] = [ALLOWED]): FakeHost {
  const allowlist = createOriginAllowlist(origins)
  let current: string | undefined
  let created = 0

  return {
    host: {
      isOpen: () => current !== undefined,
      async open(url: string): Promise<BrowserOpenResult> {
        const refusal = checkNavigation(url, allowlist)
        if (refusal !== undefined) return { ok: false, refusal }
        if (current === undefined) created += 1
        current = url
        return { ok: true, url }
      },
      async close(): Promise<void> {
        current = undefined
      },
    },
    views: () => created,
    url: () => current,
  }
}

function statusOf(outcome: BrowserOpenOutcome) {
  if (!outcome.ok) throw new Error(`expected the browser to open, got: ${outcome.refusal.message}`)
  return outcome.status
}

function refusalOf(outcome: BrowserOpenOutcome) {
  if (outcome.ok) throw new Error(`expected a refusal, got: ${JSON.stringify(outcome.status)}`)
  return outcome.refusal
}

describe("the browser surface the window chrome asks for", () => {
  it("opens the view at an allowlisted URL and reports it in status", async () => {
    const fake = fakeHost()
    const surface = createBrowserSurface({ host: () => fake.host, startUrl: () => undefined })

    const outcome = await surface.open(`${ALLOWED}/start`)

    expect(outcome).toEqual({ ok: true, status: { open: true, url: `${ALLOWED}/start` } })
    expect(fake.views()).toBe(1)
    expect(fake.url()).toBe(`${ALLOWED}/start`)
    // Status agrees with the view, not with the last request: it is read after the fact.
    expect(await surface.status()).toEqual({ open: true, url: `${ALLOWED}/start` })
  })

  it("refuses a URL the allowlist does not cover, legibly, and leaves the view closed", async () => {
    const fake = fakeHost()
    const surface = createBrowserSurface({ host: () => fake.host, startUrl: () => undefined })

    const refusal = refusalOf(await surface.open(`${FOREIGN}/elsewhere`))

    expect(refusal.code).toBe("origin_not_allowed")
    expect(refusal.origin).toBe(FOREIGN)
    // Legible: the blocked origin is named in the prose the control shows verbatim.
    expect(refusal.message).toContain(FOREIGN)
    expect(fake.views()).toBe(0)
    expect(fake.url()).toBeUndefined()
    expect(await surface.status()).toEqual({ open: false })
  })

  it("refuses a second open instead of stacking a second view", async () => {
    const fake = fakeHost()
    const surface = createBrowserSurface({ host: () => fake.host, startUrl: () => undefined })

    statusOf(await surface.open(`${ALLOWED}/first`))
    const refusal = refusalOf(await surface.open(`${ALLOWED}/second`))

    expect(refusal.code).toBe("already_open")
    expect(refusal.message).toContain("already open")
    // One view, still on the document that opened it: the second request changed nothing.
    expect(fake.views()).toBe(1)
    expect(fake.url()).toBe(`${ALLOWED}/first`)
    expect(await surface.status()).toEqual({ open: true, url: `${ALLOWED}/first` })
  })

  it("closes twice safely, including when nothing was ever opened", async () => {
    const fake = fakeHost()
    const surface = createBrowserSurface({ host: () => fake.host, startUrl: () => undefined })

    await expect(surface.close()).resolves.toBeUndefined()
    statusOf(await surface.open(`${ALLOWED}/start`))
    await expect(surface.close()).resolves.toBeUndefined()
    await expect(surface.close()).resolves.toBeUndefined()

    expect(await surface.status()).toEqual({ open: false })
    expect(fake.url()).toBeUndefined()
    // Closing a closed surface opens nothing: the next open is a first open again.
    statusOf(await surface.open(`${ALLOWED}/again`))
    expect(fake.views()).toBe(2)
  })

  it("opens the configured start page when given no URL, and says so legibly when there is none", async () => {
    const withStart = fakeHost()
    const surface = createBrowserSurface({
      host: () => withStart.host,
      startUrl: () => `${ALLOWED}/start`,
    })
    expect(statusOf(await surface.open()).url).toBe(`${ALLOWED}/start`)

    const withoutStart = fakeHost()
    const bare = createBrowserSurface({
      host: () => withoutStart.host,
      startUrl: () => undefined,
    })
    const refusal = refusalOf(await bare.open())

    expect(refusal.code).toBe("no_start_page")
    expect(refusal.message).toContain("AIVORA_BROWSER_URL")
    expect(withoutStart.views()).toBe(0)
  })

  it("opens a client's own start page and says why when the client has none", async () => {
    const opened: unknown[] = []
    const surface = createBrowserSurface({
      host: () => ({
        isOpen: () => false,
        open: async (url, clientId) => {
          opened.push([url, clientId])
          return { ok: true, url }
        },
        close: async () => {},
      }),
      startUrl: (clientId) => (clientId === undefined ? undefined : `${ALLOWED}/client`),
      clientRefusal: (clientId) => (clientId === "off" ? "Meta no está activado" : undefined),
    })

    statusOf(await surface.open(undefined, "on"))
    expect(refusalOf(await surface.open(undefined, "off")).message).toBe("Meta no está activado")
    expect(refusalOf(await surface.open(`${ALLOWED}/`, "../on")).code).toBe("browser_unavailable")
    expect(refusalOf(await surface.open()).code).toBe("no_start_page")
    expect(opened).toEqual([[`${ALLOWED}/client`, "on"]])
  })

  it("keeps the query of a page out of its log", async () => {
    const fake = fakeHost()
    const lines: string[] = []
    const surface = createBrowserSurface({
      host: () => fake.host,
      startUrl: () => undefined,
      onLog: (line) => lines.push(line),
    })
    await surface.open(`${ALLOWED}/a?token=1`)
    await surface.open(`${ALLOWED}/b`)
    expect(lines).toHaveLength(2)
    expect(lines.join()).not.toContain("token")
  })

  it("refuses an argument or a window it cannot use, rather than opening something else", async () => {
    const fake = fakeHost()
    const surface = createBrowserSurface({ host: () => fake.host, startUrl: () => undefined })

    const notAUrl = refusalOf(await surface.open(42))
    expect(notAUrl.code).toBe("invalid_url")
    expect(notAUrl.message).toContain("string")

    const empty = refusalOf(await surface.open(""))
    expect(empty.code).toBe("invalid_url")

    const windowless = createBrowserSurface({ host: () => undefined, startUrl: () => undefined })
    expect(refusalOf(await windowless.open(`${ALLOWED}/`)).code).toBe("browser_unavailable")
    expect(await windowless.status()).toEqual({ open: false })
    await expect(windowless.close()).resolves.toBeUndefined()

    expect(fake.views()).toBe(0)
  })
})
