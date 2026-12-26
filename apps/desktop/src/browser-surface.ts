import {
  type BrowserOpenOutcome,
  type BrowserRefusalReason,
  type BrowserSurfaceRefusal,
  type BrowserSurfaceRefusalCode,
  type BrowserViewStatus,
  isClientId,
} from "@aivora/contracts"
import type { BrowserOpenResult } from "./browser-host.ts"
import { recordedUrl } from "./browser-policy.ts"

/**
 * S5 a, from the window's side: the whole of what a person opening the browser can cause.
 *
 * One request in, one answer out. It sits between the three preload channels (`./bridge.ts`) and the
 * real `BrowserHost`, and it owns the three decisions the host does not make:
 *
 * - **One view per window.** A second `open` while one is open is refused with `already_open` rather
 *   than stacked or navigated: the button is a toggle, and a toggle that silently replaced the page
 *   under the user would be a different control. (T12's agent tools navigate the open view; that is
 *   the backend's path and a different request, `BrowserHost.open`'s own.)
 * - **The start page.** `open()` with no URL uses the allowlisted start page the app already has, and
 *   when none is configured the answer is a `no_start_page` refusal that says so — never a silent
 *   click that does nothing.
 * - **What `status` means.** It is a fact about the view (`isOpen`) plus the URL main opened through
 *   this surface, never a live read of the page. The renderer therefore cannot learn where a page
 *   navigated itself to: the only URL it ever sees is one it asked for (S5 b, "the renderer never
 *   receives page content").
 *
 * The allowlist is not decided here. A URL is checked by `browser-policy.ts` inside the host, on
 * every document, whoever asked — so holding this surface widens nothing.
 */

/** The part of a `BrowserHost` this layer uses. The live host satisfies it as it is. */
export interface BrowserSurfaceHost {
  isOpen(): boolean
  open(url: string, clientId?: string): Promise<BrowserOpenResult>
  close(): Promise<void>
}

export interface BrowserSurfaceOptions {
  /** The host, or `undefined` before the window exists and after it is gone. */
  readonly host: () => BrowserSurfaceHost | undefined
  /** The allowlisted start page `open()` with no URL opens, or `undefined` when none is declared. */
  readonly startUrl: (clientId?: string) => string | undefined
  readonly clientRefusal?: (clientId: string) => string | undefined
  /** Where a refusal is reported. Defaults to silence: the caller also gets it as an answer. */
  readonly onLog?: (line: string) => void
}

export interface BrowserSurface {
  /**
   * Serves one `open` request. `url` is `unknown` on purpose: it arrives from a channel, so it is
   * validated here and a value that is not a URL is refused rather than passed on.
   */
  open(url?: unknown, clientId?: unknown): Promise<BrowserOpenOutcome>
  /** Closes the view. Idempotent, and safe when there is no host, no view, or nothing ever opened. */
  close(): Promise<void>
  /** Whether the view is open, and at which URL this surface opened it. */
  status(): Promise<BrowserViewStatus>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The three reasons an `open` can be refused for by the host, and nothing invented. */
function codeOf(reason: BrowserRefusalReason): BrowserSurfaceRefusalCode {
  switch (reason) {
    case "origin_not_allowed":
      return "origin_not_allowed"
    case "invalid_url":
      return "invalid_url"
    case "load_failed":
      return "load_failed"
    default:
      // `download_not_granted` and `permission_not_granted` are one page's decisions after it
      // loaded; a load that produced one of them produced no document, which is a failed load here.
      return "load_failed"
  }
}

export function createBrowserSurface(options: BrowserSurfaceOptions): BrowserSurface {
  const log = options.onLog ?? (() => {})
  /** The URL this surface opened, which is the only URL `status` will report. */
  let openedAt: string | undefined

  function refuse(
    code: BrowserSurfaceRefusalCode,
    message: string,
    origin?: string,
  ): BrowserOpenOutcome {
    const refusal: BrowserSurfaceRefusal =
      origin === undefined ? { code, message } : { code, message, origin }
    log(`browser surface refused (${code}): ${message}`)
    return { ok: false, refusal }
  }

  /** The live host, or nothing — and when nothing, the URL this surface opened is forgotten. */
  function liveHost(): BrowserSurfaceHost | undefined {
    const host = options.host()
    if (host === undefined || !host.isOpen()) {
      openedAt = undefined
      return undefined
    }
    return host
  }

  return {
    async open(requested?: unknown, clientId?: unknown): Promise<BrowserOpenOutcome> {
      if (clientId !== undefined && !isClientId(clientId)) {
        return refuse("browser_unavailable", "El cliente de esta conversación no es válido.")
      }
      const clientRefusal = clientId === undefined ? undefined : options.clientRefusal?.(clientId)
      if (clientRefusal !== undefined) return refuse("browser_unavailable", clientRefusal)

      let url: string
      if (requested === undefined) {
        const start = options.startUrl(clientId)
        if (start === undefined) {
          return refuse(
            "no_start_page",
            "no URL was given and no start page is configured: AIVORA_BROWSER_URL is unset, so there is nothing to open",
          )
        }
        url = start
      } else if (typeof requested !== "string") {
        return refuse(
          "invalid_url",
          "the browser needs a URL as a string, or none for the start page",
        )
      } else if (requested.trim().length === 0) {
        return refuse(
          "invalid_url",
          "the URL is empty: pass an allowlisted URL, or nothing to open the start page",
        )
      } else {
        url = requested
      }

      const host = options.host()
      if (host === undefined) {
        return refuse(
          "browser_unavailable",
          "the embedded browser needs the application window, and there is none: nothing was opened",
        )
      }
      if (host.isOpen()) {
        const where = openedAt === undefined ? "" : ` at ${recordedUrl(openedAt)}`
        return refuse(
          "already_open",
          `the embedded browser is already open${where}: close it before opening another view`,
        )
      }

      let result: BrowserOpenResult
      try {
        result = await host.open(url, clientId)
      } catch (error) {
        return refuse(
          "load_failed",
          `the embedded browser could not open ${recordedUrl(url)}: ${messageOf(error)}`,
        )
      }
      if (!result.ok) {
        return refuse(codeOf(result.refusal.reason), result.refusal.message, result.refusal.origin)
      }

      openedAt = result.url
      log(`browser surface opened ${recordedUrl(result.url)}`)
      return { ok: true, status: { open: true, url: result.url } }
    },

    async close(): Promise<void> {
      // Forgotten before the host is asked, so a status read after a close is never a stale URL —
      // including when the host's own teardown fails and it reports that separately.
      openedAt = undefined
      const host = options.host()
      if (host === undefined) return
      try {
        await host.close()
      } catch (error) {
        // Closing is still a success for the caller: the surface's own teardown is reported by the
        // host's events, and a closed view leaves the toggle unpressed either way.
        log(`browser surface: the close did not finish (${messageOf(error)})`)
      }
    },

    async status(): Promise<BrowserViewStatus> {
      const host = liveHost()
      if (host === undefined) return { open: false }
      return openedAt === undefined ? { open: true } : { open: true, url: openedAt }
    },
  }
}
