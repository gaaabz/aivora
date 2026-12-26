import type { BrowserAccessOffer, SocialNetwork } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { type AccessView, createBrowserAccess } from "../src/browser-access.ts"
import type { NetworkAccess } from "../src/vault.ts"

const LOGIN = "https://www.instagram.com/accounts/login/"
const HOME = "https://www.instagram.com/"
const ACCESS = { account: "sol.invented", password: "invented-word" }

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function setup(encryption = true) {
  const saved = new Map<string, NetworkAccess>()
  const offers: (BrowserAccessOffer | null)[] = []
  const key = (clientId: string, network: SocialNetwork): string => `${clientId} ${network}`
  const access = createBrowserAccess({
    vault: {
      canEncrypt: () => encryption,
      findAccess: async (clientId, network) => saved.get(key(clientId, network)),
      saveAccess: async (clientId, network, value) => {
        saved.set(key(clientId, network), value)
        return true
      },
      forgetAccesses: async () => undefined,
    },
    onOffer: (offer) => offers.push(offer),
  })
  return { access, saved, offers, key }
}

function view(clientId = "a") {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const page = {
    url: "",
    cookie: "session",
    ready: undefined as ((ready: boolean) => void) | undefined,
    type: undefined as ((typed: unknown) => void) | undefined,
  }
  const scripts: string[] = []
  const attached = {
    clientId,
    contents: {
      getURL: () => page.url,
      isDestroyed: () => false,
      on: (name: string, listener: (...args: unknown[]) => void) => listeners.set(name, listener),
      executeJavaScriptInIsolatedWorld: (_world: number, [{ code }]: [{ code: string }]) => {
        scripts.push(code)
        if (code.includes("setTimeout(look")) {
          return new Promise((resolve) => {
            page.ready = resolve
          })
        }
        if (code.includes("isTrusted")) {
          return new Promise((resolve) => {
            page.type = resolve
          })
        }
        return Promise.resolve()
      },
    },
    cookies: { get: async () => (page.cookie === "" ? [] : [{ value: page.cookie }]) },
  } as unknown as AccessView
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const go = async (url: string): Promise<void> => {
    page.url = url
    listeners.get("did-navigate")?.({}, url)
    listeners.get("dom-ready")?.()
    await settle()
  }
  const type = async (typed: unknown = ACCESS): Promise<void> => {
    page.type?.(typed)
    await settle()
  }
  const ready = async (): Promise<void> => {
    page.ready?.(true)
    await settle()
  }
  const filled = () => scripts.filter((code) => code.includes(ACCESS.password)).length
  return { attached, page, scripts, go, type, ready, filled }
}

async function offered() {
  const test = setup()
  const browser = view()
  const release = test.access.attach(browser.attached)
  await browser.go(LOGIN)
  await browser.type()
  await browser.go(HOME)
  return { ...test, browser, release }
}

const YES = { clientId: "a", network: "instagram", save: true }

describe("saving an access", () => {
  it("asks only after the sign-in worked, with a masked account, and saves on a yes", async () => {
    const { access, saved, offers } = setup()
    const browser = view()
    access.attach(browser.attached)
    await browser.go(LOGIN)
    await browser.type()
    expect(offers).toEqual([])
    await browser.go("https://www.instagram.com/accounts/login/two_factor")
    expect(offers).toEqual([])
    await browser.go(HOME)
    expect(offers).toEqual([
      { clientId: "a", network: "instagram", account: "so•••", saved: false },
    ])
    expect(saved.size).toBe(0)
    expect(await access.answer(YES)).toEqual({ ok: true })
    expect(saved.get("a instagram")).toEqual(ACCESS)
    expect(JSON.stringify(offers)).not.toContain(ACCESS.password)
    expect(offers.at(-1)).toBeNull()
  })

  it("saves nothing on a no, and the question cannot be answered again", async () => {
    const { access, saved } = await offered()
    expect(await access.answer({ ...YES, save: false })).toEqual({ ok: true })
    expect(await access.answer(YES)).toMatchObject({ ok: false })
    expect(saved.size).toBe(0)
  })

  it.each([
    undefined,
    { ...YES, clientId: "b" },
    { ...YES, network: "facebook" },
    { ...YES, save: "yes" },
  ])("refuses an answer that does not match the question: %j", async (answer) => {
    const { access, saved } = await offered()
    expect(await access.answer(answer)).toMatchObject({ ok: false })
    expect(saved.size).toBe(0)
  })

  it("drops what was typed on a timeout and when the view closes", async () => {
    const late = await offered()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(late.offers.at(-1)).toBeNull()
    expect(await late.access.answer(YES)).toMatchObject({ ok: false })

    const closed = await offered()
    closed.release()
    expect(closed.offers.at(-1)).toBeNull()
    expect(await closed.access.answer(YES)).toMatchObject({ ok: false })
  })

  it.each([
    ["back at the sign-in page", LOGIN],
    ["at another sign-in page", "https://www.facebook.com/login/device-based/regular/login/"],
  ])("drops what was typed when the sign-in fails: %s", async (_name, url) => {
    const { access, offers } = setup()
    const browser = view()
    access.attach(browser.attached)
    await browser.go(LOGIN)
    await browser.type()
    await browser.go(url)
    await browser.go(HOME)
    expect(offers).toEqual([])
  })

  it("drops what was typed when the page left without a session", async () => {
    const { access, offers } = setup()
    const browser = view()
    access.attach(browser.attached)
    browser.page.cookie = ""
    await browser.go(LOGIN)
    await browser.type()
    await browser.go(HOME)
    browser.page.cookie = "session"
    await browser.go("https://www.instagram.com/sol/")
    expect(offers).toEqual([])
  })

  it("asks again only when something changed", async () => {
    const { access, saved, offers, key } = setup()
    saved.set(key("a", "instagram"), ACCESS)
    const browser = view()
    access.attach(browser.attached)
    await browser.go(LOGIN)
    await browser.type()
    await browser.go(HOME)
    expect(offers).toEqual([])
    await browser.go(LOGIN)
    await browser.type({ ...ACCESS, password: "changed" })
    await browser.go(HOME)
    expect(offers).toMatchObject([{ saved: true }])
  })

  it("runs nothing in the page without encryption or outside the exact page", async () => {
    const none = setup(false)
    const browser = view()
    none.access.attach(browser.attached)
    await browser.go(LOGIN)
    expect(browser.scripts).toEqual([])

    const other = view()
    setup().access.attach(other.attached)
    for (const url of [HOME, "https://www.instagram.com/accounts/emailsignup/"]) await other.go(url)
    expect(other.scripts).toEqual([])
  })
})

describe("filling an access", () => {
  it("fills the client's own access once the fields are there", async () => {
    const { access, saved, key } = setup()
    saved.set(key("a", "instagram"), ACCESS)
    const browser = view()
    access.attach(browser.attached)
    await browser.go(LOGIN)
    expect(browser.filled()).toBe(0)
    await browser.ready()
    expect(browser.filled()).toBe(1)
    expect(browser.scripts.join()).not.toMatch(/submit|\.click\(/)
  })

  it("fills nothing of another client", async () => {
    const { access, saved, key } = setup()
    saved.set(key("a", "instagram"), ACCESS)
    const browser = view("b")
    access.attach(browser.attached)
    await browser.go(LOGIN)
    await browser.ready()
    expect(browser.filled()).toBe(0)
  })

  it("checks the address again right before filling", async () => {
    const { access, saved, key } = setup()
    saved.set(key("a", "instagram"), ACCESS)
    const browser = view()
    access.attach(browser.attached)
    await browser.go(LOGIN)
    browser.page.url = "https://www.instagram.com/accounts/emailsignup/"
    await browser.ready()
    expect(browser.filled()).toBe(0)
  })
})
