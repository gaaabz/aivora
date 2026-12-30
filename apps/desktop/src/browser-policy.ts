import { createHash } from "node:crypto"
import {
  type BrowserRefusalReason,
  isClientId,
  META_BUSINESS_ORIGIN,
  type MetaAddress,
  parseMetaAddress,
  SOCIAL_NETWORKS,
  type SocialNetwork,
} from "@aivora/contracts"
import type { WebPreferences, WebRequestFilter } from "electron"

/**
 * S5 b's security posture, as decisions rather than as prose: which origins the embedded
 * browser may load, which partition it gets, and which flags its page runs under.
 *
 * Nothing here touches Electron at runtime — the flags are a value of the real
 * `WebPreferences` type and the allowlist is a pure function — so the policy can be
 * pinned by fast tests while `browser-host.ts` applies exactly the same values to a live
 * `WebContentsView` (`browser-host.test.ts` observes the applied result).
 */

/** Prefix of the in-memory partitions. Never `persist:`, so nothing reaches disk. */
export const BROWSER_PARTITION_PREFIX = "aivora-browser"

const CLIENT_PARTITION_PREFIX = "aivora-client"

/** The scope's browser profile (§5). Recorded with every navigation; one per scope. */
export const DEFAULT_BROWSER_PROFILE_ID = "aivora.browser.default"

/**
 * The reasons this policy can refuse for, named once in the shared contract (`browser.ts`) so §7
 * can audit a refusal: `webview.refused` carries the reason, and a reason that existed only inside
 * main could not be recorded.
 */
export type RefusalReason = BrowserRefusalReason

/** A refusal the host observed and reported: never a silent drop. */
export interface BrowserRefusal {
  readonly reason: RefusalReason
  /** The URL that was refused, or the page it was refused from. */
  readonly url: string
  /** The blocked origin, when the refusal is about one. Named in the message too. */
  readonly origin?: string
  readonly message: string
}

export interface OriginAllowlist {
  readonly origins: readonly string[]
  allows(rawUrl: string): boolean
}

/**
 * What the allowlist governs: **documents**, meaning the main document and every frame.
 *
 * It does not govern passive sub-resources — images, fonts, stylesheets, media, and the
 * `fetch`/`xhr` a page makes from an allowed origin. Those are not documents, an ordinary
 * page cannot work without them, and refusing them would turn the allowlist into a
 * content filter nobody asked for. So "checked on every navigation" means every
 * navigation that fetches a document, never "every request".
 *
 * This is the request filter `browser-host.ts` installs ahead of the network, narrowed to
 * the two resource types `webRequest` reports for documents. Electron emits
 * `will-navigate`/`will-redirect` for the main frame only, which is why the frame check
 * cannot live there.
 */
export function documentRequestFilter(): WebRequestFilter {
  return {
    urls: ["<all_urls>"],
    types: ["mainFrame", "subFrame"],
  }
}

export function recordedUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    return url.protocol === "http:" || url.protocol === "https:"
      ? `${url.origin}${url.pathname}`
      : url.protocol
  } catch {
    return rawUrl.split(/[?#]/)[0] ?? ""
  }
}

export function metaAddressOf(rawUrl: string): MetaAddress | undefined {
  if (originOf(rawUrl) !== META_BUSINESS_ORIGIN) return undefined
  const { searchParams } = new URL(rawUrl)
  const only = (name: string): string | undefined => {
    const [value, another] = searchParams.getAll(name)
    return another === undefined ? value : undefined
  }
  return parseMetaAddress({ pageId: only("asset_id"), businessId: only("business_id") })
}

const SIGN_IN_SEGMENTS: ReadonlySet<string> = new Set([
  "login",
  "login.php",
  "loginpage",
  "oauth",
  "reauth",
  "checkpoint",
  "challenge",
  "two_factor",
  "two_step_verification",
  "auth_platform",
  "recover",
  "password",
  "onetap",
  "signup",
  "emailsignup",
  "reg",
  "r.php",
])

export function isSignInPage(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  return (
    url.hostname === "auth.meta.com" ||
    url.pathname
      .toLowerCase()
      .split("/")
      .some((segment) => SIGN_IN_SEGMENTS.has(segment))
  )
}

const VERIFICATION_SEGMENTS: ReadonlySet<string> = new Set([
  "checkpoint",
  "challenge",
  "two_factor",
  "two_step_verification",
  "auth_platform",
  "onetap",
])

export function isVerificationPage(rawUrl: string): boolean {
  return (
    URL.canParse(rawUrl) &&
    new URL(rawUrl).pathname.split("/").some((segment) => VERIFICATION_SEGMENTS.has(segment))
  )
}

export const ACCESS_PAGES: Readonly<Record<SocialNetwork, readonly string[]>> = {
  instagram: ["https://www.instagram.com/accounts/login"],
  facebook: ["https://www.facebook.com/login", "https://www.facebook.com/login.php"],
  tiktok: ["https://www.tiktok.com/login/phone-or-email/email"],
}

export function accessNetwork(rawUrl: string): SocialNetwork | undefined {
  if (!URL.canParse(rawUrl)) return undefined
  const { origin, pathname, username, password } = new URL(rawUrl)
  if (username !== "" || password !== "") return undefined
  const page = origin + pathname.replace(/\/$/, "")
  return SOCIAL_NETWORKS.find((network) => ACCESS_PAGES[network].includes(page))
}

export interface RejectedOriginEntry {
  readonly entry: string
  readonly reason: string
}

export interface ParsedAllowlist {
  readonly origins: readonly string[]
  readonly rejected: readonly RejectedOriginEntry[]
}

/** The origin of a URL, or nothing when it has none this surface may load. */
export function originOf(rawUrl: string): string | undefined {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  return url.origin
}

/**
 * Why a declared entry is not an acceptable origin, or nothing when it is.
 *
 * The declared list is the §1.2 `net.hosts` shape narrowed to what a browser actually
 * loads: an explicit scheme, host and (when not the default) port. Wildcards are refused
 * outright, matching §1.2's "explicit hostnames; no wildcard TLDs".
 */
function invalidOriginReason(entry: string): string | undefined {
  if (entry.includes("*")) return "wildcards are not allowed"
  let url: URL
  try {
    url = new URL(entry)
  } catch {
    return "not an absolute origin (expected scheme://host[:port])"
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return `scheme ${url.protocol} is not allowed`
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return "credentials are not allowed in a declared origin"
  }
  if (url.pathname !== "/" || url.search.length > 0 || url.hash.length > 0) {
    return "must be a bare origin, without path, query or fragment"
  }
  return undefined
}

/**
 * Splits a declared list into the origins it really allows and the entries it refuses.
 *
 * Nothing throws and nothing is guessed: a malformed entry allows nothing and is reported,
 * so a typo in the declared list is a visible refusal rather than a quiet widening.
 */
export function parseAllowedOrigins(declared: readonly string[]): ParsedAllowlist {
  const origins: string[] = []
  const rejected: RejectedOriginEntry[] = []
  const seen = new Set<string>()

  for (const declaredEntry of declared) {
    const entry = declaredEntry.trim()
    if (entry.length === 0) {
      rejected.push({ entry: declaredEntry, reason: "an empty entry declares nothing" })
      continue
    }
    const reason = invalidOriginReason(entry)
    if (reason !== undefined) {
      rejected.push({ entry, reason })
      continue
    }
    const origin = new URL(entry).origin
    if (seen.has(origin)) continue
    seen.add(origin)
    origins.push(origin)
  }

  return { origins, rejected }
}

/** Exact-origin membership: no subdomains, no ports, no wildcards implied. */
export function createOriginAllowlist(origins: readonly string[]): OriginAllowlist {
  const allowed = [...origins]
  return Object.freeze({
    origins: Object.freeze(allowed),
    allows(rawUrl: string): boolean {
      const origin = originOf(rawUrl)
      return origin !== undefined && allowed.includes(origin)
    },
  })
}

/**
 * The navigation check: default deny, and the refusal names the blocked origin.
 *
 * It is applied to the first load, to every document a page navigates itself to, to every
 * server-side redirect and to every frame document on the page (see `browser-host.ts`),
 * so an allowed page cannot walk the view out of the list. It is a check on documents
 * only: the images, fonts and `fetch` calls an allowed page makes are not navigations and
 * are not refused (see `documentRequestFilter`).
 */
export function checkNavigation(
  rawUrl: string,
  allowlist: OriginAllowlist,
): BrowserRefusal | undefined {
  const recorded = recordedUrl(rawUrl)
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return {
      reason: "invalid_url",
      url: recorded,
      message: `navigation to ${recorded} refused: not an absolute URL`,
    }
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      reason: "invalid_url",
      url: recorded,
      message: `navigation to ${recorded} refused: scheme ${url.protocol} is not allowed`,
    }
  }

  if (url.username.length > 0 || url.password.length > 0) {
    return {
      reason: "invalid_url",
      url: recorded,
      message: `navigation to ${recorded} refused: URLs with embedded credentials are not allowed`,
    }
  }

  if (!allowlist.allows(rawUrl)) {
    return {
      reason: "origin_not_allowed",
      url: recorded,
      origin: url.origin,
      message: `navigation to ${recorded} refused: origin ${url.origin} is not in the browser allowlist`,
    }
  }

  return undefined
}

/** S5 d: downloads are not granted, and a refused one is reported, not swallowed. */
export function downloadRefusal(rawUrl: string): BrowserRefusal {
  const pageUrl = recordedUrl(rawUrl)
  return {
    reason: "download_not_granted",
    url: pageUrl,
    message: `download refused from ${pageUrl}: the embedded browser is not granted downloads`,
  }
}

/** S5 d: no page permission (media, geolocation, notifications, …) is granted. */
export function permissionRefusal(rawUrl: string, permission: string): BrowserRefusal {
  const pageUrl = recordedUrl(rawUrl)
  return {
    reason: "permission_not_granted",
    url: pageUrl,
    message: `permission ${permission} refused for ${pageUrl}: the embedded browser is not granted permissions`,
  }
}

export function loadFailureRefusal(rawUrl: string, reason: string): BrowserRefusal {
  const url = recordedUrl(rawUrl)
  return {
    reason: "load_failed",
    url,
    message: `navigation to ${url} failed: ${reason}`,
  }
}

function slug(value: string, fallback: string): string {
  const slugged = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slugged.length > 0 ? slugged : fallback
}

export function clientProfileId(clientId: string): string {
  return `aivora.browser.client.${clientId}`
}

export function clientStorageName(clientId: string): string {
  if (!isClientId(clientId)) throw new Error("clientStorageName: the client id is not valid")
  const digest = createHash("sha256").update(clientId).digest("hex").slice(0, 32)
  return `${CLIENT_PARTITION_PREFIX}-${digest}`
}

export function clientPartitionName(clientId: string): string {
  return `persist:${clientStorageName(clientId)}`
}

/**
 * The partition for one opening without a client: the profile's name plus this opening's id.
 *
 * Never prefixed with `persist:`, so Chromium keeps the session in memory and gives it no
 * storage directory, and the unique opening id means a reopened view cannot inherit the
 * previous session's cookie jar even in the same run (S5 b: it survives nothing).
 */
export function browserPartitionName(profileId: string, openingId: string): string {
  if (profileId.trim().length === 0) throw new Error("browserPartitionName: profileId is required")
  if (openingId.trim().length === 0) throw new Error("browserPartitionName: openingId is required")
  return `${BROWSER_PARTITION_PREFIX}-${slug(profileId, "profile")}-${slug(openingId, "opening")}`
}

/**
 * The flags of the hosted page, all of S5 b's checklist in one place.
 *
 * No `preload` key at all: the hosted page has no bridge into the app. `nodeIntegration`,
 * `nodeIntegrationInSubFrames` off, `contextIsolation` and `sandbox` on. The app window's
 * own `webPreferences` are untouched by this: a `WebContentsView` carries its own.
 */
export function browserViewPreferences(partition: string): Readonly<WebPreferences> {
  return Object.freeze({
    partition,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
  })
}
