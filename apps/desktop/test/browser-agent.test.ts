import type { BrowserAgentUse, BrowserOutcome } from "@aivora/contracts"
import type { WebContents } from "electron"
import { describe, expect, it } from "vitest"
import { createBrowserAgent } from "../src/browser-agent.ts"
import type { BrowserHost } from "../src/browser-host.ts"

const PROFILE = "https://www.instagram.com/sol/"

function setup() {
  const page = {
    url: PROFILE,
    showing: true,
    popup: false,
    signIn: false,
    captcha: false,
    failed: false,
    notices: [] as string[],
    mark: "one",
    role: "link",
    name: "Reels",
    link: "https://www.instagram.com/sol/reels/",
    there: true,
    onCapture: () => undefined as unknown,
  }
  const commands: { readonly method: string; readonly params: Record<string, unknown> }[] = []
  const uses: (BrowserAgentUse | null)[] = []
  const contents = {
    getURL: () => page.url,
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: [{ code: string }]) =>
      code.includes("createTreeWalker")
        ? { text: "Hola", truncated: false }
        : {
            signIn: page.signIn,
            captcha: page.captcha,
            failed: page.failed,
            notices: page.notices,
            mark: page.mark,
            x: 0,
            y: 0,
            width: 500,
            height: 700,
            ratio: 1,
          },
    debugger: {
      isAttached: () => true,
      attach: () => undefined,
      sendCommand: async (method: string, params: Record<string, unknown>) => {
        commands.push({ method, params })
        if (method === "Page.captureScreenshot") {
          page.onCapture()
          return { data: "anBn" }
        }
        if (method === "Runtime.evaluate") return { result: { objectId: "o" } }
        if (method === "Accessibility.getPartialAXTree") {
          return { nodes: [{ role: { value: page.role }, name: { value: page.name } }] }
        }
        if (method === "Runtime.callFunctionOn") {
          const still = String(params.functionDeclaration).includes("=== this\n")
          return {
            result: { value: still ? page.there : { labels: [], link: page.link, field: false } },
          }
        }
        return {}
      },
    },
  }
  const host = {
    clientId: "a",
    webContents: contents as unknown as WebContents,
    signInOpen: () => page.popup,
    checkDocument: () => undefined,
    showing: (clientId: string) => page.showing && clientId === "a",
    allows: () => true,
    open: async (url: string) => ({ ok: true, url }),
  } as unknown as BrowserHost
  const agent = createBrowserAgent({
    host: () => host,
    capture: async () => ({ ok: false, message: "" }),
    onUse: (use) => uses.push(use),
  })
  const run = (action: string, extra: object = {}, clientId = "a", threadId = "t") =>
    agent.run({ action, threadId, ...extra }, clientId, { abandoned: false })
  const presses = () =>
    commands.filter(
      ({ method, params }) =>
        method === "Input.dispatchMouseEvent" && params.type === "mousePressed",
    ).length
  return { page, commands, uses, agent, run, presses }
}

function agentResult(outcome: BrowserOutcome) {
  if (!outcome.ok || outcome.result.operation !== "agent") throw new Error(JSON.stringify(outcome))
  return outcome.result
}

function refusal(outcome: BrowserOutcome): string {
  return outcome.ok ? "ok" : outcome.refusal.code
}

async function looking() {
  const test = setup()
  await test.run("state", { start: true })
  const { look } = agentResult(await test.run("look"))
  return { ...test, captureId: look?.captureId }
}

describe("what the agent sees", () => {
  it("gets a capture and the text of a public page", async () => {
    const { run, uses } = setup()
    await run("state", { start: true })
    expect(agentResult(await run("look"))).toMatchObject({
      page: "ready",
      look: { image: "anBn", width: 500, height: 700, text: "Hola" },
    })
    expect(uses).toEqual([{ clientId: "a", threadId: "t" }])
  })

  it.each([
    ["sign_in", { signIn: true }],
    ["sign_in", { popup: true }],
    ["captcha", { captcha: true }],
    ["captcha", { notices: ["Confirma que eres una persona"] }],
    ["limited", { notices: ["You’re Temporarily Blocked"] }],
    ["limited", { notices: ["Inténtalo de nuevo más tarde"] }],
    ["not_readable", { url: "https://www.instagram.com/direct/inbox/" }],
  ])("gets only the state %s", async (state, change) => {
    const { page, run, commands } = setup()
    Object.assign(page, change)
    await run("state", { start: true })
    for (const action of ["look", "click", "scroll", "back", "posts"]) {
      const result = agentResult(await run(action, { captureId: 1, x: 5, y: 5 }))
      expect(result.page).toBe(state)
      expect(result).not.toHaveProperty("look")
      expect(result).not.toHaveProperty("posts")
    }
    expect(commands).toEqual([])
  })

  it("drops the capture when a sign-in appears while it is taken", async () => {
    const { page, run } = setup()
    page.onCapture = () => {
      page.signIn = true
    }
    await run("state", { start: true })
    const result = agentResult(await run("look"))
    expect(result.page).toBe("sign_in")
    expect(result).not.toHaveProperty("look")
  })
})

describe("the click of the agent", () => {
  it("presses a reading link of the last capture once", async () => {
    const { run, presses, captureId } = await looking()
    const click = { captureId, x: 10, y: 10 }
    expect(agentResult(await run("click", click)).clicked).toMatchObject({ name: "Reels" })
    expect(presses()).toBe(1)
    expect(refusal(await run("click", click))).toBe("stale_capture")
    expect(presses()).toBe(1)
  })

  it("refuses an old capture, a moved page and a point outside", async () => {
    const { page, run, presses, captureId } = await looking()
    expect(refusal(await run("click", { captureId: 99, x: 1, y: 1 }))).toBe("stale_capture")
    expect(refusal(await run("click", { captureId, x: 900, y: 1 }))).toBe("invalid_arguments")
    page.there = false
    expect(refusal(await run("click", { captureId, x: 1, y: 1 }))).toBe("stale_capture")
    page.there = true
    page.mark = "scrolled"
    expect(refusal(await run("click", { captureId, x: 1, y: 1 }))).toBe("stale_capture")
    expect(presses()).toBe(0)
  })

  it("refuses an action that writes", async () => {
    const { page, run, presses, captureId } = await looking()
    Object.assign(page, { role: "button", name: "Seguir", link: "" })
    expect(refusal(await run("click", { captureId, x: 1, y: 1 }))).toBe("click_refused")
    expect(presses()).toBe(0)
  })
})

describe("who uses the browser", () => {
  it("does nothing for a client the person is not seeing", async () => {
    const { run, commands } = setup()
    expect(agentResult(await run("state", { start: true }, "b"))).toMatchObject({
      visible: false,
      page: "none",
    })
    for (const action of ["open", "look", "click", "scroll", "back", "posts"]) {
      expect(refusal(await run(action, { url: PROFILE }, "b"))).toBe("not_visible")
    }
    expect(commands).toEqual([])
  })

  it("stops when the person closes it, until the turn is released", async () => {
    const { run, agent, uses } = await looking()
    agent.personClosed()
    expect(uses.at(-1)).toBeNull()
    expect(refusal(await run("look"))).toBe("browser_closed")
    expect(refusal(await run("state", { start: true }))).toBe("browser_closed")
    await run("release")
    expect(refusal(await run("state", { start: true }))).toBe("ok")
  })

  it("is not released by another conversation", async () => {
    const { run } = await looking()
    await run("release", {}, "a", "other")
    expect(refusal(await run("look"))).toBe("ok")
    expect(refusal(await run("look", {}, "a", "other"))).toBe("browser_unavailable")
  })
})
