import { META_ORIGINS } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import {
  ACCESS_PAGES,
  accessNetwork,
  BROWSER_PARTITION_PREFIX,
  browserPartitionName,
  browserViewPreferences,
  checkNavigation,
  clientPartitionName,
  createOriginAllowlist,
  documentRequestFilter,
  isSignInPage,
  loadFailureRefusal,
  metaAddressOf,
  originOf,
  parseAllowedOrigins,
  recordedUrl,
} from "../src/browser-policy.ts"

/**
 * S5 b, the decision half: which origins the embedded browser may load, which
 * partition it gets and which flags its page runs under.
 *
 * The wiring of these decisions into a live view (refused navigation, cookie
 * teardown, destroyed page) is observed in `browser-host.test.ts` against real
 * Electron; this file only pins the policy the host applies, so a rule that
 * changes shows up as an exact string rather than as a smoke test.
 *
 * Everything here is about behaviour a caller can see: what `open`-worthy URL is
 * refused, what the refusal says, and what flags the view is created with.
 */

const FOREIGN = "http://127.0.0.1:4100"
const ALLOWED = "http://127.0.0.1:4200"

function refusal(url: string, origins: readonly string[] = [ALLOWED]): string | undefined {
  const verdict = checkNavigation(url, createOriginAllowlist(origins))
  return verdict?.message
}

describe("the pages where an access is read or filled", () => {
  it("knows the official sign-in page of each network, and the agent never sees one", () => {
    expect(accessNetwork("https://www.instagram.com/accounts/login/?next=%2Fsol%2F")).toBe(
      "instagram",
    )
    expect(accessNetwork("https://www.facebook.com/login/?next=x")).toBe("facebook")
    expect(accessNetwork("https://www.facebook.com/login.php")).toBe("facebook")
    expect(accessNetwork("https://www.tiktok.com/login/phone-or-email/email")).toBe("tiktok")
    for (const page of Object.values(ACCESS_PAGES).flat()) expect(isSignInPage(page)).toBe(true)
  })

  it.each([
    "http://www.instagram.com/accounts/login/",
    "https://instagram.com/accounts/login/",
    "https://www.instagram.com.evil.test/accounts/login/",
    "https://www.instagram.com:8443/accounts/login/",
    "https://www.instagram.com@evil.test/accounts/login/",
    "https://user:word@www.instagram.com/accounts/login/",
    "https://www.instagram.com/",
    "https://www.instagram.com/accounts/login/two_factor",
    "https://www.instagram.com/accounts/emailsignup/",
    "https://www.instagram.com/accounts/password/reset/",
    "https://www.facebook.com/login/device-based/regular/login/",
    "https://www.facebook.com/accounts/login/",
    "https://business.facebook.com/login/",
    "https://www.tiktok.com/signup/phone-or-email/email",
    "not a url",
  ])("is not one: %s", (url) => {
    expect(accessNetwork(url)).toBeUndefined()
  })
})

describe("the browser allowlist", () => {
  it("denies everything when the declared list is empty", () => {
    const verdict = checkNavigation(`${FOREIGN}/anything`, createOriginAllowlist([]))

    expect(verdict?.reason).toBe("origin_not_allowed")
    expect(verdict?.origin).toBe(FOREIGN)
    expect(verdict?.message).toBe(
      `navigation to ${FOREIGN}/anything refused: origin ${FOREIGN} is not in the browser allowlist`,
    )
  })

  it("allows exactly the declared origin, path included", () => {
    expect(refusal(`${ALLOWED}/`)).toBeUndefined()
    expect(refusal(`${ALLOWED}/deep/page?q=1#hash`)).toBeUndefined()
  })

  it("refuses a different port, scheme, host or subdomain of an allowed origin", () => {
    const origins = ["https://example.com"]

    for (const url of [
      "https://example.com:8443/",
      "http://example.com/",
      "https://evil.example/",
      "https://sub.example.com/",
    ]) {
      expect(checkNavigation(url, createOriginAllowlist(origins))?.reason).toBe(
        "origin_not_allowed",
      )
    }
  })

  it("refuses schemes that are not http(s) and URLs carrying credentials", () => {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,<b>x</b>"]) {
      expect(checkNavigation(url, createOriginAllowlist([ALLOWED]))?.reason).toBe("invalid_url")
    }

    const withCredentials = "http://user:secret@127.0.0.1:4200/"
    expect(checkNavigation(withCredentials, createOriginAllowlist([ALLOWED]))?.message).toBe(
      "navigation to http://127.0.0.1:4200/ refused: URLs with embedded credentials are not allowed",
    )
  })

  it("refuses a URL it cannot parse, naming it", () => {
    const verdict = checkNavigation("not a url", createOriginAllowlist([ALLOWED]))

    expect(verdict?.reason).toBe("invalid_url")
    expect(verdict?.message).toBe("navigation to not a url refused: not an absolute URL")
  })

  it("rejects declared entries that are not explicit origins, and keeps the valid ones", () => {
    const parsed = parseAllowedOrigins([
      "https://example.com",
      "https://*.example.com",
      "https://example.com/path",
      "file:///tmp/page.html",
      "example.com",
      "https://example.com",
      "  https://docs.example.com  ",
    ])

    expect(parsed.origins).toEqual(["https://example.com", "https://docs.example.com"])
    expect(parsed.rejected.map((entry) => entry.entry)).toEqual([
      "https://*.example.com",
      "https://example.com/path",
      "file:///tmp/page.html",
      "example.com",
    ])
    for (const rejection of parsed.rejected) {
      expect(rejection.reason.length).toBeGreaterThan(0)
    }
  })

  it("reports the origin of a URL, or nothing when it has none", () => {
    expect(originOf(`${ALLOWED}/x`)).toBe(ALLOWED)
    expect(originOf("file:///etc/passwd")).toBeUndefined()
    expect(originOf("nonsense")).toBeUndefined()
  })
})

describe("the allowlist's reach", () => {
  it("covers every document load and only documents, never passive sub-resources", () => {
    const filter = documentRequestFilter()

    // Every URL, so no origin escapes by scheme or by host shape…
    expect(filter.urls).toEqual(["<all_urls>"])
    // …narrowed to the documents: the main one and every frame, which is what
    // `will-navigate`/`will-redirect` cannot see.
    expect(filter.types).toEqual(["mainFrame", "subFrame"])
    // An allowed page's images, fonts, stylesheets, media and fetch calls are not
    // documents and are not checked: blocking them would break ordinary pages.
    for (const passive of ["image", "font", "stylesheet", "script", "media", "xhr"]) {
      expect(filter.types).not.toContain(passive)
    }
  })
})

describe("what is recorded of a URL", () => {
  it("drops the query, the fragment and the credentials", () => {
    expect(recordedUrl("https://user:pass@www.facebook.com/a?token=1#frag")).toBe(
      "https://www.facebook.com/a",
    )
    expect(recordedUrl("data:text/html,secret")).toBe("data:")
    expect(recordedUrl("nonsense?token=1")).toBe("nonsense")
  })

  it("keeps them out of every refusal", () => {
    const blocked = checkNavigation(`${FOREIGN}/a?token=1#frag`, createOriginAllowlist([ALLOWED]))
    const failed = loadFailureRefusal(`${ALLOWED}/a?token=1`, "ERR_ABORTED")
    expect(JSON.stringify([blocked, failed])).not.toContain("token")
    expect(blocked?.url).toBe(`${FOREIGN}/a`)
  })
})

describe("the page named by an address of Meta", () => {
  const PLANNER = "https://business.facebook.com/latest/content_calendar"

  it("is only its two identifiers", () => {
    expect(metaAddressOf(`${PLANNER}?business_id=2002&asset_id=1001&token=secret#x`)).toEqual({
      pageId: "1001",
      businessId: "2002",
    })
    expect(metaAddressOf(`${PLANNER}?asset_id=1001`)).toEqual({ pageId: "1001" })
  })

  it("is nothing when the address is not clear or not of the planner's site", () => {
    for (const url of [
      PLANNER,
      `${PLANNER}?asset_id=1001&asset_id=1002`,
      `${PLANNER}?asset_id=10a`,
      `${PLANNER}?asset_id=${"1".repeat(21)}`,
      "https://www.facebook.com/?asset_id=1001",
      "https://business.facebook.com.evil.test/?asset_id=1001",
      "nonsense?asset_id=1001",
    ]) {
      expect(metaAddressOf(url), url).toBeUndefined()
    }
  })
})

describe("the Meta sites", () => {
  it("are exact https origins without wildcards, loopback or files", () => {
    expect(parseAllowedOrigins(META_ORIGINS)).toEqual({ origins: META_ORIGINS, rejected: [] })
    const allowlist = createOriginAllowlist(META_ORIGINS)
    for (const origin of META_ORIGINS) expect(origin.startsWith("https://")).toBe(true)
    for (const url of [
      "http://www.facebook.com/",
      "https://l.facebook.com/",
      "https://www.facebook.com.evil.test/",
      "http://127.0.0.1:4200/",
      "http://localhost/",
      "file:///c:/secret.txt",
    ]) {
      expect(checkNavigation(url, allowlist), url).toBeDefined()
    }
  })

  it("tells sign-in and verification pages from the rest", () => {
    for (const url of [
      "https://business.facebook.com/business/loginpage/?next=x",
      "https://www.facebook.com/login.php",
      "https://www.facebook.com/v20.0/dialog/oauth?client_id=1",
      "https://www.facebook.com/two_step_verification/two_factor/",
      "https://www.instagram.com/accounts/login/two_factor",
      "https://www.instagram.com/challenge/1",
      "https://auth.meta.com/",
    ]) {
      expect(isSignInPage(url), url).toBe(true)
    }
    for (const url of [
      "https://business.facebook.com/latest/home",
      "https://www.instagram.com/loginfans/",
      "about:blank",
      "",
    ]) {
      expect(isSignInPage(url), url).toBe(false)
    }
  })
})

describe("a client's partition", () => {
  it("is persistent, stable and different for each client, whatever the case of the id", () => {
    expect(clientPartitionName("client-a")).toMatch(/^persist:aivora-client-[0-9a-f]{32}$/)
    expect(clientPartitionName("client-a")).toBe(clientPartitionName("client-a"))
    expect(clientPartitionName("client-a").toLowerCase()).not.toBe(
      clientPartitionName("Client-A").toLowerCase(),
    )
  })

  it("is never named from an invalid id", () => {
    for (const id of ["", "../other", "a/b", "a b"]) {
      expect(() => clientPartitionName(id)).toThrow(/not valid/)
    }
  })
})

describe("the browser partition", () => {
  it("is an in-memory partition that is never the persistent form", () => {
    const name = browserPartitionName("aivora.browser.default", "0a1b2c3d")

    expect(name.startsWith(`${BROWSER_PARTITION_PREFIX}-`)).toBe(true)
    expect(name).toBe("aivora-browser-aivora.browser.default-0a1b2c3d")
    expect(name.startsWith("persist:")).toBe(false)
  })

  it("differs per opening, so a reopened view cannot inherit an old session", () => {
    const first = browserPartitionName("aivora.browser.default", "0a1b2c3d")
    const second = browserPartitionName("aivora.browser.default", "9f8e7d6c")

    expect(first).not.toBe(second)
    expect(first.split("-").slice(0, 3)).toEqual(second.split("-").slice(0, 3))
  })

  it("slugged the profile id into a partition-safe name and refuses an empty one", () => {
    expect(browserPartitionName("Scope: Default/One", "0a1b")).toMatch(
      /^aivora-browser-[a-z0-9._-]+$/,
    )
    expect(() => browserPartitionName("", "0a1b")).toThrow(/profileId/)
    expect(() => browserPartitionName("aivora.browser.default", "")).toThrow(/openingId/)
  })
})

describe("the hosted page's flags", () => {
  it("has no Node, no preload, an isolated context and the OS sandbox, on its own partition", () => {
    const prefs = browserViewPreferences("aivora-browser-aivora.browser.default-0a1b2c3d")

    expect(prefs.partition).toBe("aivora-browser-aivora.browser.default-0a1b2c3d")
    expect(prefs.nodeIntegration).toBe(false)
    expect(prefs.nodeIntegrationInSubFrames).toBe(false)
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.sandbox).toBe(true)
    expect(prefs.webSecurity).toBe(true)
    // No preload script at all: the key is absent rather than empty.
    expect(prefs.preload).toBeUndefined()
    expect("preload" in prefs).toBe(false)
    // The hosted page must not be able to host further <webview> guests.
    expect(prefs.webviewTag).toBeUndefined()
  })
})
