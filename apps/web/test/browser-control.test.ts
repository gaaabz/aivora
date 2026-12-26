import type {
  BrowserBridge,
  BrowserOpenOutcome,
  BrowserSurfaceRefusal,
  BrowserViewStatus,
} from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import { readBrowserStatus, toggleBrowser } from "../src/browser/control.ts"
import { browserLabel } from "../src/browser/label.ts"

/**
 * S5 a, the control's half: what the window chrome derives from one request.
 *
 * There is no DOM library in this workspace, so the component's rendering — that it is a `<button>`
 * with an accessible name, reachable by keyboard, carrying `aria-pressed={state.open}` — is not
 * asserted here, and nothing below pretends to. What is asserted is the observable half the
 * rendering is a one-line binding of: the state the control shows is read back from `status`, so a
 * refused open leaves it unpressed and a lying answer from `open` does not press it either.
 *
 * The refusal prose used below is the shape main produces (`browser-policy.ts`), because the
 * control must show it verbatim rather than replace it with a generic failure.
 */

interface CallLog {
  readonly opened: (string | undefined)[]
  closed: number
  read: number
}

function fakeBridge(config: {
  readonly open?: (url?: string) => Promise<BrowserOpenOutcome>
  readonly close?: () => Promise<void>
  readonly status: () => Promise<BrowserViewStatus>
}): { readonly bridge: BrowserBridge; readonly calls: CallLog } {
  const calls: CallLog = { opened: [], closed: 0, read: 0 }
  const bridge: BrowserBridge = {
    async open(url?: string) {
      calls.opened.push(url)
      const answer = config.open?.(url)
      return answer ?? { ok: true, status: { open: true } }
    },
    async close() {
      calls.closed += 1
      await config.close?.()
    },
    async status() {
      calls.read += 1
      return config.status()
    },
  }
  return { bridge, calls }
}

const ALLOWED = "http://127.0.0.1:4401"
const FOREIGN = "http://127.0.0.1:4402"

const foreignRefusal: BrowserSurfaceRefusal = {
  code: "origin_not_allowed",
  origin: FOREIGN,
  message: `navigation to ${FOREIGN}/elsewhere refused: origin ${FOREIGN} is not in the browser allowlist`,
}

describe("the browser control's state", () => {
  it("derives the pressed state from status, not from the answer to the click", async () => {
    // The view says it is closed even though `open` answered "opened": the control must believe
    // the view. This is the difference between reflecting reality and local optimism.
    const { bridge, calls } = fakeBridge({
      open: async () => ({ ok: true, status: { open: true, url: `${ALLOWED}/start` } }),
      status: async () => ({ open: false }),
    })

    const state = await toggleBrowser(bridge, false)

    expect(state).toEqual({ open: false })
    expect(calls.opened).toEqual([undefined])
    // It asked the view afterwards instead of trusting the answer it was given.
    expect(calls.read).toBeGreaterThanOrEqual(1)
  })

  it("takes the pressed state and the URL from status once the view is really open", async () => {
    const { bridge } = fakeBridge({ status: async () => ({ open: true, url: `${ALLOWED}/start` }) })

    expect(await toggleBrowser(bridge, false)).toEqual({ open: true, url: `${ALLOWED}/start` })
    expect(await readBrowserStatus(bridge)).toEqual({ open: true, url: `${ALLOWED}/start` })
  })

  it("closes when pressed and stays unpressed afterwards", async () => {
    const { bridge, calls } = fakeBridge({ status: async () => ({ open: false }) })

    expect(await toggleBrowser(bridge, true)).toEqual({ open: false })
    expect(calls.closed).toBe(1)
    expect(calls.opened).toEqual([])
  })

  it("shows a refusal verbatim, naming what was refused, and stays unpressed", async () => {
    const { bridge } = fakeBridge({
      open: async () => ({ ok: false, refusal: foreignRefusal }),
      status: async () => ({ open: false }),
    })

    const state = await toggleBrowser(bridge, false)

    expect(state.open).toBe(false)
    expect(state.message).toBe(foreignRefusal.message)
    expect(state.message).toContain(FOREIGN)
  })

  it("shows the no-start-page refusal instead of failing silently", async () => {
    const { bridge } = fakeBridge({
      open: async () => ({
        ok: false,
        refusal: {
          code: "no_start_page",
          message:
            "no URL was given and no start page is configured: AIVORA_BROWSER_URL is unset, so there is nothing to open",
        },
      }),
      status: async () => ({ open: false }),
    })

    const state = await toggleBrowser(bridge, false)

    expect(state.open).toBe(false)
    expect(state.message).toContain("AIVORA_BROWSER_URL")
  })

  it("never throws when the channel or the bridge is gone, and says so", async () => {
    const broken = fakeBridge({
      status: async () => {
        throw new Error("the ipc channel is gone")
      },
    })
    const failed = await readBrowserStatus(broken.bridge)
    expect(failed.open).toBe(false)
    expect(failed.message).toContain("the ipc channel is gone")

    const absent = await readBrowserStatus(undefined)
    expect(absent.open).toBe(false)
    expect(absent.message).toBeTruthy()

    const absentToggle = await toggleBrowser(undefined, false)
    expect(absentToggle.open).toBe(false)
    expect(absentToggle.message).toBeTruthy()
  })
})

describe("the control's own name", () => {
  it("names itself by the action it will take, not by the surface it toggles", () => {
    expect(browserLabel(false)).toBe("Abrir el navegador")
    expect(browserLabel(true)).toBe("Cerrar el navegador")
  })
})
