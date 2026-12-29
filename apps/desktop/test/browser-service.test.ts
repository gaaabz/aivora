import type { BrowserOperation, BrowserOutcome, MainMessage } from "@aivora/contracts"
import type { WebContents } from "electron"
import { describe, expect, it, vi } from "vitest"
import type { BrowserHost } from "../src/browser-host.ts"
import { createBrowserService, withinDeadline } from "../src/browser-service.ts"

/**
 * S5 c / T12, the parts of main's half that need no live page: the deadline every operation is
 * held to, the answers a call gets when there is no browser to serve it, and the one state a real
 * page cannot be asked to hold for a whole deadline — a page that answers nothing at all.
 *
 * Everything that needs real Electron — a real view, a real document, real input events — is
 * observed in `browser-host.test.ts` against the fixture runner. No host behaviour is faked here:
 * the cases below are the ones where there *is* no host (`host: () => undefined` before the window
 * exists and after it is gone) or where the host's page has stopped answering, which is a page the
 * service must bound by itself.
 */

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** A `browser.result` for one call, or the reason the test saw something else. */
function answerFor(messages: readonly MainMessage[], id: string): BrowserOutcome {
  for (const message of messages) {
    if (message.type !== "browser.result" || message.id !== id) continue
    const { type, id: _answered, ...outcome } = message
    return outcome
  }
  throw new Error(`no answer for ${id}: ${JSON.stringify(messages)}`)
}

function refusalOf(outcome: BrowserOutcome) {
  if (outcome.ok) throw new Error("expected a refusal")
  return outcome.refusal
}

describe("a service whose answer has to arrive before the backend gives up", () => {
  /**
   * The backend channel's own default (`DEFAULT_DEADLINE_MS` in `apps/backend/src/browser-channel.ts`).
   *
   * Its timer starts when the call is sent, which is strictly before this end sees it, so an equal
   * default here can never be delivered: the backend drops the answer as late and reports `timeout`
   * for an operation the service answered in time (R4-equal-default-deadlines).
   */
  const BACKEND_DEADLINE_MS = 10_000

  /** A page that never answers: the CDP command it is handed is never resolved. */
  function stalledHost(): BrowserHost {
    const contents = {
      getURL: () => "http://127.0.0.1:4100/",
      debugger: {
        isAttached: () => true,
        attach: () => {},
        sendCommand: () => new Promise(() => {}),
      },
    }
    return {
      webContents: contents as unknown as WebContents,
      checkDocument: () => undefined,
      signInOpen: () => false,
    } as unknown as BrowserHost
  }

  it("answers a busy page before the backend's bound expires, so the answer is delivered", async () => {
    vi.useFakeTimers()
    try {
      const messages: MainMessage[] = []
      const service = createBrowserService({
        host: stalledHost,
        post: (message) => messages.push(message),
      })

      const handled = service.handle({
        type: "browser.call",
        id: "call-1",
        operation: "read_text",
        arguments: {},
      })

      // One millisecond short of the backend's deadline: its answer must already be on its way.
      await vi.advanceTimersByTimeAsync(BACKEND_DEADLINE_MS - 1)
      expect(messages).toHaveLength(1)
      const refusal = refusalOf(answerFor(messages, "call-1"))
      expect(refusal.code).toBe("timeout")
      expect(refusal.message).toContain(`${String(service.deadlineMs)}ms`)
      // The service's default is the shorter of the two, which is what makes that possible.
      expect(service.deadlineMs).toBeLessThan(BACKEND_DEADLINE_MS)
      await handled
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("what an agent may not touch", () => {
  function serviceOver(options: {
    readonly clientId?: string
    readonly url?: string
    readonly signInOpen?: boolean
    readonly value?: unknown
  }) {
    const messages: MainMessage[] = []
    const commands: string[] = []
    const opened: unknown[] = []
    const contents = {
      getURL: () => options.url ?? "https://www.facebook.com/page?token=1",
      debugger: {
        isAttached: () => true,
        attach: () => {},
        sendCommand: async (method: string) => {
          commands.push(method)
          return { result: { value: options.value } }
        },
      },
    }
    const host = {
      clientId: options.clientId,
      webContents: contents as unknown as WebContents,
      checkDocument: () => undefined,
      signInOpen: () => options.signInOpen === true,
      open: async (url: string, clientId?: string) => {
        opened.push([url, clientId])
        return { ok: true, url }
      },
    } as unknown as BrowserHost
    const service = createBrowserService({
      host: () => host,
      post: (message) => messages.push(message),
    })
    const call = async (operation: BrowserOperation, clientId?: unknown) => {
      const id = `call-${String(messages.length)}`
      await service.handle({
        type: "browser.call",
        id,
        operation,
        arguments: {
          url: options.url ?? "https://www.facebook.com/next?token=1",
          selector: "#x",
          text: "t",
        },
        ...(clientId === undefined ? {} : { clientId }),
      })
      return answerFor(messages, id)
    }
    return { call, commands, opened }
  }

  const operations: readonly BrowserOperation[] = [
    "navigate",
    "read_text",
    "click",
    "type",
    "snapshot",
    "click_ref",
    "type_ref",
    "attach_files",
  ]

  it("does nothing while a sign-in or verification page is open", async () => {
    const { call, commands, opened } = serviceOver({ signInOpen: true })
    for (const operation of operations) {
      expect(refusalOf(await call(operation)).code).toBe("sign_in_open")
    }
    expect(commands).toEqual([])
    expect(opened).toEqual([])
  })

  it("does not read, click or type when the page shows a password or code field", async () => {
    const { call, commands } = serviceOver({ value: "sign_in" })
    for (const operation of ["read_text", "click", "type"] as const) {
      expect(refusalOf(await call(operation)).code).toBe("sign_in_open")
    }
    expect(new Set(commands)).toEqual(new Set(["Runtime.evaluate"]))
  })

  it("never reaches the browser of another client", async () => {
    const { call, commands, opened } = serviceOver({ clientId: "client-a" })
    for (const operation of operations) {
      expect(refusalOf(await call(operation, "client-b")).code).toBe("browser_unavailable")
      expect(refusalOf(await call(operation)).code).toBe("browser_unavailable")
    }
    expect(refusalOf(await call("read_text", "../client-a")).code).toBe("invalid_arguments")
    expect(commands).toEqual([])
    expect(opened).toEqual([])
  })

  it("stays on Meta even when the person opened TikTok for that client", async () => {
    const { call, commands, opened } = serviceOver({
      clientId: "client-a",
      url: "https://www.tiktok.com/@sol",
    })
    expect(refusalOf(await call("navigate", "client-a")).code).toBe("origin_not_allowed")
    for (const operation of ["read_text", "click", "type", "snapshot"] as const) {
      expect(refusalOf(await call(operation, "client-a")).code).toBe("document_not_allowed")
    }
    expect(commands).toEqual([])
    expect(opened).toEqual([])
  })

  it("serves its own client and answers URLs without their query", async () => {
    const { call, opened } = serviceOver({
      clientId: "client-a",
      value: { text: "hola", truncated: false },
    })
    expect(await call("navigate", "client-a")).toEqual({
      ok: true,
      result: { operation: "navigate", url: "https://www.facebook.com/next" },
    })
    expect(opened).toEqual([["https://www.facebook.com/next?token=1", "client-a"]])
    expect(await call("read_text", "client-a")).toMatchObject({
      ok: true,
      result: { url: "https://www.facebook.com/page", text: "hola" },
    })
  })
})

describe("the operations on an element of a snapshot", () => {
  function pageWith(options: {
    readonly name?: string
    readonly reachable?: boolean
    readonly files?: readonly string[]
    readonly mode?: string
  }) {
    const messages: MainMessage[] = []
    const commands: { readonly method: string; readonly params: unknown }[] = []
    const listeners = new Set<(event: unknown, method: string, params: unknown) => void>()
    const contents = {
      getURL: () => "https://business.facebook.com/latest",
      debugger: {
        isAttached: () => true,
        attach: () => {},
        on: (_name: string, listener: (event: unknown, method: string, params: unknown) => void) =>
          listeners.add(listener),
        off: (_name: string, listener: (event: unknown, method: string, params: unknown) => void) =>
          listeners.delete(listener),
        sendCommand: async (method: string, params: { readonly type?: string }) => {
          commands.push({ method, params })
          if (method === "Runtime.evaluate") return { result: { value: false } }
          if (method === "DOM.resolveNode") return { object: { objectId: "o" } }
          if (method === "Runtime.callFunctionOn") {
            const reachable = options.reachable ?? true
            return { result: { value: { x: 10, y: 20, reachable } } }
          }
          if (method === "Accessibility.getPartialAXTree") {
            const name = { value: options.name ?? "Añadir foto" }
            return { nodes: [{ nodeId: "1", backendDOMNodeId: 4, name }] }
          }
          if (params?.type === "mouseReleased") {
            const chooser = { backendNodeId: 40, mode: options.mode ?? "selectMultiple" }
            for (const listener of listeners) listener({}, "Page.fileChooserOpened", chooser)
          }
          return {}
        },
      },
    }
    const host = {
      clientId: "client-a",
      webContents: contents as unknown as WebContents,
      checkDocument: () => undefined,
      signInOpen: () => false,
    } as unknown as BrowserHost
    const pieceFiles = vi.fn(async () => options.files ?? [])
    const service = createBrowserService({
      host: () => host,
      post: (message) => messages.push(message),
      pieceFiles,
    })
    const call = async (operation: BrowserOperation) => {
      await service.handle({
        type: "browser.call",
        id: "call-1",
        operation,
        clientId: "client-a",
        arguments: {
          ref: 4,
          name: "Añadir foto",
          pieceId: "p",
          revision: 3,
          path: "C:\\secret.txt",
        },
      })
      return answerFor(messages, "call-1")
    }
    const sent = (method: string) => commands.filter((command) => command.method === method)
    return { call, sent, pieceFiles, listeners }
  }

  it("attaches the files main found for the piece, whatever the call says", async () => {
    const files = ["C:\\data\\a.png", "C:\\data\\b.mp4"]
    const page = pageWith({ files })
    expect((await page.call("attach_files")).ok).toBe(true)
    expect(page.pieceFiles).toHaveBeenCalledWith("client-a", { pieceId: "p", revision: 3 })
    expect(page.sent("DOM.setFileInputFiles").map(({ params }) => params)).toEqual([
      { files, backendNodeId: 40 },
    ])
    expect(page.sent("Page.setInterceptFileChooserDialog").at(-1)?.params).toEqual({
      enabled: false,
    })
    expect(page.listeners.size).toBe(0)
  })

  it("attaches nothing without files or when the page takes only one", async () => {
    const missing = pageWith({ files: [] })
    expect(refusalOf(await missing.call("attach_files")).code).toBe("files_not_available")
    expect(missing.sent("Input.dispatchMouseEvent")).toEqual([])
    const single = pageWith({ files: ["a", "b"], mode: "selectSingle" })
    expect(refusalOf(await single.call("attach_files")).code).toBe("input_failed")
    expect(single.sent("DOM.setFileInputFiles")).toEqual([])
  })

  it("does not click an element that changed its name or is covered", async () => {
    for (const page of [pageWith({ name: "Publicar" }), pageWith({ reachable: false })]) {
      expect(refusalOf(await page.call("click_ref")).code).toBe("element_not_found")
      expect(page.sent("Input.dispatchMouseEvent")).toEqual([])
    }
    const page = pageWith({})
    expect((await page.call("click_ref")).ok).toBe(true)
    expect(page.sent("Input.dispatchMouseEvent")).toHaveLength(3)
  })
})

describe("the deadline every browser operation runs under", () => {
  it("answers the work when the work finishes first, and clears its timer", async () => {
    const answer = await withinDeadline(Promise.resolve("page"), 5_000, () => "timed out")
    expect(answer).toBe("page")
  })

  it("answers the deadline's own refusal when the work never settles, and holds the bound", async () => {
    vi.useFakeTimers()
    try {
      const started = Date.now()
      const work = withinDeadline(new Promise<string>(() => {}), 40, () => "timed out")
      const answered = vi.fn()
      void work.then(answered)
      await vi.advanceTimersByTimeAsync(39)
      expect(answered).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(answered).toHaveBeenCalledOnce()
      const elapsed = Date.now() - started

      expect(await work).toBe("timed out")
      expect(elapsed).toBeGreaterThanOrEqual(40)
      expect(elapsed).toBeLessThan(1_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it("refuses a deadline that is not a positive, finite number of milliseconds", async () => {
    for (const deadline of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(withinDeadline(Promise.resolve(1), deadline, () => 0)).rejects.toThrow(TypeError)
    }
  })
})

describe("a browser that is not hosted", () => {
  function serviceWithoutHost(options: { deadlineMs?: number } = {}) {
    const messages: MainMessage[] = []
    const service = createBrowserService({
      host: () => undefined,
      post: (message) => messages.push(message),
      ...options,
    })
    return { service, messages }
  }

  const operations: readonly BrowserOperation[] = [
    "navigate",
    "read_text",
    "click",
    "type",
    "snapshot",
    "click_ref",
    "type_ref",
    "attach_files",
  ]

  it("refuses every operation as unavailable, once each, instead of hanging", async () => {
    const { service, messages } = serviceWithoutHost()

    for (const [index, operation] of operations.entries()) {
      await service.handle({
        type: "browser.call",
        id: `call-${String(index)}`,
        operation,
        arguments: { url: "http://127.0.0.1:4100/", selector: "#x", text: "t" },
      })
    }

    expect(messages).toHaveLength(operations.length)
    for (const [index, operation] of operations.entries()) {
      const refusal = refusalOf(answerFor(messages, `call-${String(index)}`))
      expect(refusal.code).toBe("browser_unavailable")
      expect(refusal.operation).toBe(operation)
      expect(refusal.message).toContain("no browser is hosted")
    }
  })

  it("ignores a message that is not a call, so the handshake and other traffic are not answered", async () => {
    const { service, messages } = serviceWithoutHost()

    await service.handle({ type: "ready", port: 1234 })
    await service.handle({ type: "browser.event", event: { kind: "closed", profile: "p" } })
    await service.handle("nonsense")

    expect(messages).toEqual([])
  })

  it("answers a call whose id it cannot use with nothing at all, and one it can use once", async () => {
    const { service, messages } = serviceWithoutHost()

    await service.handle({ type: "browser.call", id: "", operation: "read_text", arguments: {} })
    expect(messages).toEqual([])

    await service.handle({
      type: "browser.call",
      id: "call-1",
      operation: "read_text",
      arguments: {},
    })
    await tick()
    expect(messages).toHaveLength(1)
  })

  it("refuses an operation that is not one of its own, under the id it was given", async () => {
    const { service, messages } = serviceWithoutHost()

    await service.handle({
      type: "browser.call",
      id: "call-9",
      operation: "execute_javascript",
      arguments: {},
    })

    const refusal = refusalOf(answerFor(messages, "call-9"))
    expect(refusal.code).toBe("invalid_arguments")
    expect(refusal.message).toContain("execute_javascript")
  })
})
