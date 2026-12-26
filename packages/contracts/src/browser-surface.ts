/**
 * S5 a: the browser surface the *window chrome* asks for, and the bridge that carries it
 * (types only, no runtime code).
 *
 * This is deliberately not `./browser.ts`. That file is the agent's side of the surface — four
 * tools, a channel between main and the backend, page text and automation. A person clicking a
 * button in the window needs three things and none of the others, so the two are separate shapes
 * and cannot be confused: nothing here carries page text, storage, a selector, a cookie or a
 * `webContents`, and there is no operation on this side that reads a page at all.
 *
 * What the renderer may learn about the surface is the whole of the information flow:
 *
 *     renderer --open(url?) / close()--> main     a request, refused when the allowlist of
 *                                                 `browser-policy.ts` does not cover it
 *     renderer <--status--------------- main     whether the view is open, and at the URL main
 *                                                 itself opened
 *
 *     renderer <--blocked origin------- main     the origin of a document main refused, and
 *                                                 nothing else about it
 *
 * There is no event stream of the page's navigations, no title, no favicon, and no way to reach the
 * view's `webContents`. The renderer asks; main decides and answers.
 */

import type { BrowserProfileCommand, BrowserProfileOutcome } from "./browser-profile.ts"
import type { SocialNetwork } from "./social-post.ts"

/**
 * What the chrome may know about the view: that it is open, and at which URL.
 *
 * `url` is the URL **main opened** for this renderer, not a live read of the page — so a renderer
 * cannot learn where a page navigated itself to, and the only URL it ever sees is one it asked for.
 * It is absent when the surface did not open the view (the start page opened at launch, say), or
 * when the view is closed.
 */
export interface BrowserViewStatus {
  readonly open: boolean
  readonly url?: string
}

/**
 * Why a request from the window was refused, in one closed union.
 *
 * Three are the surface's own policy (`origin_not_allowed`, `invalid_url`, `load_failed`), and
 * three are this side's: `already_open` for a second open instead of a stacked view,
 * `no_start_page` for "open the browser" with nothing configured to open, and
 * `browser_unavailable` for a request that arrived when there was no window to host a view.
 */
export type BrowserSurfaceRefusalCode =
  | "origin_not_allowed"
  | "invalid_url"
  | "load_failed"
  | "already_open"
  | "no_start_page"
  | "browser_unavailable"

/**
 * A refusal the user can act on: prose that names what was refused, not a silent no-op.
 *
 * The control shows `message` verbatim, which is why the refusal carries it instead of a code the
 * renderer would have to translate: the sentence that names the blocked origin is produced where
 * the decision is made (`browser-policy.ts`).
 */
export interface BrowserSurfaceRefusal {
  readonly code: BrowserSurfaceRefusalCode
  readonly message: string
  /** The blocked origin, when the refusal is about one. Named in `message` too. */
  readonly origin?: string
}

/** One request's answer: the view's status as it is now, or the refusal that stopped it. */
export type BrowserOpenOutcome =
  | { readonly ok: true; readonly status: BrowserViewStatus }
  | { readonly ok: false; readonly refusal: BrowserSurfaceRefusal }

/**
 * The browser's methods on `window.aivora`, and no others.
 *
 * Closed on purpose, like `getBackendConfig`: named functions, each with its own fixed
 * channel, so the renderer holds no `ipcRenderer`, no channel name and no generic `send` it could
 * use to ask main for anything else. Holding `open` does not widen what may be loaded — the
 * allowlist decides that in main, on every document, whoever asked.
 */
export interface BrowserBridge {
  /** Opens the surface at `url`, or at the configured start page when no URL is given. */
  open(url?: string, clientId?: string): Promise<BrowserOpenOutcome>
  /** Closes the surface. Idempotent: closing a closed one is not an error. */
  close(byPerson?: boolean): Promise<void>
  /** Whether the view is open, and at which URL main opened it. */
  status(): Promise<BrowserViewStatus>
  setBounds?(bounds: BrowserViewBounds | null, clientId?: string): Promise<void>
  profile?(command: BrowserProfileCommand): Promise<BrowserProfileOutcome>
  onBlocked?(handler: (origin: string) => void): () => void
  onNetwork?(handler: (network: SocialNetwork | null) => void): () => void
  onAgent?(handler: (use: BrowserAgentUse | null) => void): () => void
  capture?(clientId: string): Promise<CaptureOutcome>
  onAccess?(handler: (offer: BrowserAccessOffer | null) => void): () => void
  answerAccess?(answer: BrowserAccessAnswer): Promise<BrowserAccessOutcome>
}

export interface BrowserAccessOffer {
  readonly clientId: string
  readonly network: SocialNetwork
  readonly account: string
  readonly saved: boolean
}

export interface BrowserAccessAnswer {
  readonly clientId: string
  readonly network: SocialNetwork
  readonly save: boolean
}

export type BrowserAccessOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string }

export interface BrowserAgentUse {
  readonly clientId: string
  readonly threadId: string
  readonly url?: string
}

export interface BrowserRequest {
  readonly need: "show" | "permission" | "sign_in" | "captcha"
  readonly clientId: string
  readonly network: SocialNetwork
}

export type CaptureGap = "image" | "whole" | "text" | "rest" | "link"

export interface CapturedPost {
  readonly image: string
  readonly text: string
  readonly link?: string
  readonly gaps: readonly CaptureGap[]
}

export type CaptureOutcome =
  | {
      readonly ok: true
      readonly network: SocialNetwork
      readonly choose: boolean
      readonly posts: readonly CapturedPost[]
    }
  | { readonly ok: false; readonly message: string }

export interface BrowserViewBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
