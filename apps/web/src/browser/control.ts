import type { BrowserBridge } from "@aivora/contracts"

/**
 * S5 a, the control's state: the only thing the window chrome decides about the browser.
 *
 * The control is a toggle, so it has exactly one state to get right — pressed or not — and the rule
 * is that it is a fact about the view rather than a memory of the click. Every function here ends by
 * reading `status`, and none of them trusts what it asked for: a click that main refused leaves the
 * control unpressed because the view is closed, not because the request failed, and a click that
 * main accepted still shows the view's own answer. That is the difference between reflecting reality
 * and local optimism.
 *
 * A refusal is carried, not swallowed: `message` is main's own sentence, shown verbatim, which is why
 * a blocked origin, an absent start page or a second open each read as something the user can act on.
 * Nothing else about the surface is here — no page text, no navigation stream, no storage.
 */

export interface BrowserControlState {
  /** Whether the control is pressed. Read from `status`, never inferred from the click. */
  readonly open: boolean
  /** The URL main opened, when it opened one for this renderer. */
  readonly url?: string
  /** A refusal to show the user, verbatim. Absent when the last request was answered. */
  readonly message?: string
}

/** Shown when the renderer has no bridge at all (a plain browser window, or a failed preload). */
const NO_BRIDGE = "el navegador no está disponible en esta ventana: falta el puente de Electron"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The view's status as it is now, or the failure to read it, said out loud. */
export async function readBrowserStatus(
  bridge: BrowserBridge | undefined,
): Promise<BrowserControlState> {
  if (bridge === undefined) return { open: false, message: NO_BRIDGE }
  try {
    return withoutMessage(await bridge.status())
  } catch (error) {
    return { open: false, message: `no se pudo leer el estado del navegador: ${messageOf(error)}` }
  }
}

/**
 * One toggle press: open when it was unpressed, close when it was pressed.
 *
 * `pressed` is the state the control is showing, so the request is always the one the user meant,
 * even if the view changed underneath it. Whatever happens, the answer is `status` — plus, when the
 * request was refused, the refusal's own sentence.
 */
export async function toggleBrowser(
  bridge: BrowserBridge | undefined,
  pressed: boolean,
  clientId?: string,
): Promise<BrowserControlState> {
  if (bridge === undefined) return { open: false, message: NO_BRIDGE }

  try {
    if (pressed) {
      await bridge.close()
      return withoutMessage(await bridge.status())
    }

    const outcome = await bridge.open(undefined, clientId)
    // Read the view afterwards in both cases: an accepted request and a refused one are answered by
    // the same fact, and only the refusal adds something to read.
    return outcome.ok
      ? withoutMessage(await bridge.status())
      : { ...withoutMessage(await bridge.status()), message: outcome.refusal.message }
  } catch (error) {
    return { open: false, message: `el navegador no respondió: ${messageOf(error)}` }
  }
}

export async function navigateBrowser(
  bridge: BrowserBridge | undefined,
  url: string,
  clientId?: string,
): Promise<BrowserControlState> {
  if (bridge === undefined) return { open: false, message: NO_BRIDGE }

  try {
    await bridge.close()
    const outcome = await bridge.open(url, clientId)
    return outcome.ok
      ? withoutMessage(await bridge.status())
      : { ...withoutMessage(await bridge.status()), message: outcome.refusal.message }
  } catch (error) {
    return { open: false, message: `el navegador no respondió: ${messageOf(error)}` }
  }
}

/** One status answer as the control's state: the URL travels, and no message. */
function withoutMessage(status: {
  readonly open: boolean
  readonly url?: string
}): BrowserControlState {
  return status.url === undefined ? { open: status.open } : { open: status.open, url: status.url }
}
