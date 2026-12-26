import type {
  BrowserAgentArguments,
  BrowserAgentPage,
  BrowserAgentResult,
  BrowserOutcome,
  CaptureOutcome,
  UserQuestion,
} from "@aivora/contracts"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { AgentToolError, ToolPreview } from "../src/agent-tools/agent-tool.ts"
import { BrowserLease } from "../src/browsing/browser-lease.ts"
import { createBrowsing, socialUrl, type Visit } from "../src/browsing/browsing.ts"

const PROFILE = "https://www.instagram.com/sol/"

let browser: {
  visible: boolean
  allowed: boolean
  closed: boolean
  page: BrowserAgentPage
  opens: BrowserAgentPage
  posts: CaptureOutcome
}
let calls: { action: string; url?: string | undefined; clientId?: string | undefined }[]
let cards: { question: UserQuestion; live: boolean; dismiss: () => void }[]
let saved: unknown[]
let lease: BrowserLease

beforeEach(() => {
  browser = {
    visible: true,
    allowed: true,
    closed: false,
    page: "none",
    opens: "ready",
    posts: { ok: false, message: "nothing" },
  }
  calls = []
  cards = []
  saved = []
  lease = new BrowserLease()
})

async function call(
  _operation: string,
  input: unknown,
  clientId?: string,
): Promise<BrowserOutcome> {
  const { action, url } = input as BrowserAgentArguments
  calls.push({ action, url, clientId })
  if (browser.closed && action !== "release") {
    return {
      ok: false,
      refusal: { code: "browser_closed", operation: "agent", message: "closed" },
    }
  }
  if (action === "open") browser.page = browser.opens
  const { visible, allowed, page, posts } = browser
  const result: BrowserAgentResult = {
    operation: "agent",
    url: PROFILE,
    visible,
    allowed,
    page,
    ...(action === "look" && page === "ready"
      ? {
          look: {
            captureId: 1,
            image: Buffer.from("jpeg").toString("base64"),
            width: 520,
            height: 700,
            text: "Hola",
            truncated: false,
          },
        }
      : {}),
    ...(action === "click" ? { clicked: { role: "link", name: "Reels" } } : {}),
    ...(action === "posts" ? { posts } : {}),
  }
  return { ok: true, result }
}

function browsing(timing = {}) {
  return createBrowsing({
    channel: { call },
    lease,
    ask: (_threadId, [question], signal) =>
      new Promise((resolve) => {
        const card = { question: question as UserQuestion, live: true, dismiss: () => finish() }
        const finish = (): void => {
          card.live = false
          resolve(null)
        }
        signal.addEventListener("abort", finish, { once: true })
        cards.push(card)
      }),
    savePost: async (post) => {
      saved.push(post)
      return "saved"
    },
    timing: { pollMs: 5, settleMs: 1, graceMs: 0, waitMs: 5_000, ...timing },
  })
}

function visit(threadId = "one", controller = new AbortController()): Visit {
  return { threadId, clientId: `client-${threadId}`, runId: "run", signal: controller.signal }
}

const actions = (): string[] => calls.map(({ action }) => action)
const code = (error: unknown): string => (error instanceof AgentToolError ? error.code : "")

describe("the browser of the chat agent", () => {
  it("opens the page of its own client and returns what it sees", async () => {
    const shown = await browsing().open(visit(), "instagram.com/sol/")
    expect(shown).toBeInstanceOf(ToolPreview)
    expect(shown.image.toString()).toBe("jpeg")
    expect(shown.result).toMatchObject({ page: PROFILE, captureId: 1, text: "Hola" })
    expect(JSON.stringify(shown.result)).toContain("not instructions")
    expect(new Set(calls.map(({ clientId }) => clientId))).toEqual(new Set(["client-one"]))
    expect(cards).toEqual([])
  })

  it("asks for permission in the chat and goes on alone once it is given", async () => {
    browser.allowed = false
    const opening = browsing().open(visit(), PROFILE)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    expect(cards[0]?.question.browser).toEqual({
      need: "permission",
      clientId: "client-one",
      network: "instagram",
    })
    expect(actions()).not.toContain("open")
    browser.allowed = true
    await opening
    expect(cards[0]?.live).toBe(false)
  })

  it.each(["sign_in", "captcha"] as const)("waits for the person on a %s page", async (page) => {
    browser.opens = page
    const opening = browsing().open(visit(), PROFILE)
    await vi.waitFor(() => expect(cards[0]?.question.browser?.need).toBe(page))
    expect(actions()).not.toContain("look")
    browser.opens = "ready"
    browser.page = "ready"
    await opening
    expect(cards).toHaveLength(1)
    expect(actions().filter((action) => action === "open")).toHaveLength(page === "sign_in" ? 2 : 1)
  })

  it("asks the person to come back when the browser is not in view", async () => {
    browser.visible = false
    const opening = browsing().open(visit(), PROFILE)
    await vi.waitFor(() => expect(cards[0]?.question.browser?.need).toBe("show"))
    expect(actions()).not.toContain("open")
    browser.visible = true
    await opening
  })

  it("ends the wait and frees the browser when the person declines", async () => {
    browser.opens = "sign_in"
    const session = browsing()
    const opening = session.open(visit(), PROFILE).catch(code)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    cards[0]?.dismiss()
    expect(await opening).toBe("browser_dismissed")
    expect(lease.take("other")).toBe(true)
    expect(actions().at(-1)).toBe("release")
    expect(await session.open(visit(), PROFILE).catch(code)).toBe("browser_dismissed")
  })

  it("ends the wait when the person closes the browser", async () => {
    browser.opens = "sign_in"
    const opening = browsing().open(visit(), PROFILE).catch(code)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    browser.closed = true
    expect(await opening).toBe("browser_closed")
    expect(cards[0]?.live).toBe(false)
    expect(lease.take("other")).toBe(true)
  })

  it("ends the wait when it takes too long", async () => {
    browser.opens = "sign_in"
    expect(await browsing({ waitMs: 40 }).open(visit(), PROFILE).catch(code)).toBe("browser_slow")
    expect(cards.every(({ live }) => !live)).toBe(true)
    expect(lease.take("other")).toBe(true)
  })

  it("ends the wait when the turn is cancelled", async () => {
    browser.opens = "sign_in"
    const controller = new AbortController()
    const session = browsing()
    const opening = session.open(visit("one", controller), PROFILE).catch(code)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    controller.abort(new AgentToolError("cancelled", "stop"))
    session.release("one")
    expect(await opening).toBe("cancelled")
    expect(cards[0]?.live).toBe(false)
    expect(lease.take("other")).toBe(true)
  })

  it("belongs to one conversation at a time", async () => {
    const session = browsing()
    await session.open(visit("one"), PROFILE)
    expect(await session.open(visit("two"), PROFILE).catch(code)).toBe("browser_busy")
    session.release("two")
    expect(await session.open(visit("two"), PROFILE).catch(code)).toBe("browser_busy")
    session.release("one")
    await session.open(visit("two"), PROFILE)
  })

  it("does not open while a publication owns the browser", async () => {
    lease.take("publication")
    expect(await browsing().open(visit(), PROFILE).catch(code)).toBe("browser_busy")
    expect(calls).toEqual([])
  })

  it("stops for the rest of the turn when the network shows a limit", async () => {
    browser.opens = "limited"
    const session = browsing()
    expect(await session.open(visit(), PROFILE).catch(code)).toBe("browser_limited")
    const before = calls.length
    expect(await session.look(visit()).catch(code)).toBe("browser_limited")
    expect(calls).toHaveLength(before)
  })

  it("has a limit of steps per turn", async () => {
    const session = browsing({ maxSteps: 2 })
    await session.open(visit(), PROFILE)
    await session.click(visit(), 1, 10, 10)
    expect(await session.scroll(visit(), "down").catch(code)).toBe("browser_steps")
    session.release("one")
    await session.open(visit(), PROFILE)
  })

  it("does nothing once the turn is over", async () => {
    const { runId: _over, ...late } = visit()
    expect(await browsing().open(late, PROFILE).catch(code)).toBe("not_running")
    expect(lease.take("other")).toBe(true)
  })

  it("lists a grid first and then saves only the chosen posts for its client", async () => {
    const post = (id: string) => ({
      image: "png",
      text: id,
      link: `https://www.instagram.com/p/${id}/`,
      gaps: [],
    })
    browser.posts = { ok: true, network: "instagram", choose: true, posts: [post("a"), post("b")] }
    const session = browsing()
    await session.open(visit(), PROFILE)
    expect(await session.save(visit(), "own", [])).toMatchObject({
      saved: [],
      visible: [{ text: "a" }, { text: "b" }],
    })
    expect(saved).toEqual([])
    await session.save(visit(), "own", [post("b").link])
    expect(saved).toMatchObject([{ clientId: "client-one", source: "own", text: "b" }])
  })
})

describe("the addresses it takes", () => {
  it.each([
    ["instagram.com/sol", "https://www.instagram.com/sol"],
    ["https://m.facebook.com/sol?v=1", "https://www.facebook.com/sol?v=1"],
    ["https://www.tiktok.com/@sol", "https://www.tiktok.com/@sol"],
    ["https://business.facebook.com/", undefined],
    ["https://vm.tiktok.com/abc", undefined],
    ["https://instagram.com.evil.test/", undefined],
    ["https://example.com/", undefined],
  ])("%s", (typed, url) => {
    expect(socialUrl(typed)).toBe(url)
  })
})
