import type {
  BrowserOperation,
  BrowserOutcome,
  BrowserPageDialog,
  MainMessage,
} from "@aivora/contracts"
import type { WebContents } from "electron"
import { describe, expect, it, vi } from "vitest"
import type { BrowserHost, CaptureRequest } from "../src/browser-host.ts"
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

const holdPage = (scale = 1) => ({ scale: Promise.resolve(scale), release: vi.fn() })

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
    "picture",
    "point",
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
      isDestroyed: () => false,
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
      holdPage,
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

describe("a page with frames and dialogs", () => {
  const PAGE = "https://business.facebook.com/latest"
  const FAR = "https://ads.example"
  const FRAME_OWNER = 50
  const FAR_OWNER = 60
  const CREATE = 4
  const text = (value: string) => ({ value })
  const node = (nodeId: string, role: string, name: string, id: number, childIds: string[] = []) =>
    ({ nodeId, role: text(role), name: text(name), backendDOMNodeId: id, childIds }) as const
  const NODES = {
    main: [
      node("1", "RootWebArea", "Meta", 1, ["2", "3", "5"]),
      node("2", "button", "Crear", CREATE),
      node("3", "Iframe", "", FRAME_OWNER),
      node("5", "Iframe", "", FAR_OWNER),
    ],
    inner: [
      node("1", "RootWebArea", "", 1, ["2"]),
      node("2", "dialog", "Novedades", 2, ["3"]),
      node("3", "button", "Ahora no", CREATE),
    ],
  }

  const VIEW = { address: PAGE, document: 1, scroll: 0, width: 2000, height: 1000 }

  function framedPage({
    scale = 1,
    ...options
  }: {
    readonly deadlineMs?: number
    readonly captureMs?: number
    readonly scale?: number
  } = {}) {
    const messages: MainMessage[] = []
    const sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = []
    const listeners = new Set<(...args: unknown[]) => void>()
    const state = {
      top: undefined as number | undefined,
      reachable: true,
      loader: "loader-1",
      view: VIEW,
      passing: [] as (typeof VIEW)[],
      onCapture: () => {},
      signIn: false,
      checkFails: false,
      farLoaded: true,
      size: { width: 1568, height: 784 },
      captureHangs: false,
      hangs: undefined as string | undefined,
      url: PAGE,
      extra: [] as ReturnType<typeof node>[],
      captures: 0,
      stopped: 0,
    }
    const box = (id: unknown) =>
      id === FRAME_OWNER
        ? { content: [100, 200], width: 300, height: 200 }
        : { content: [500, 200], width: 100, height: 100 }
    const answer = (method: string, params: Record<string, unknown>, sessionId?: string) => {
      const where = sessionId === undefined ? "main" : "inner"
      switch (method) {
        case "Runtime.evaluate": {
          const whole = String(params.expression).includes("innerWidth")
          return { result: { value: whole ? (state.passing.shift() ?? state.view) : false } }
        }
        case "Target.setAutoAttach":
          if (params.autoAttach === true && sessionId === undefined) {
            const attached = { sessionId: "s1", targetInfo: { targetId: "inner" } }
            for (const listener of listeners) listener({}, "Target.attachedToTarget", attached, "")
          }
          return {}
        case "Page.getFrameTree": {
          const failed = { url: "chrome-error://chromewebdata/", unreachableUrl: `${FAR}/ad` }
          const far = {
            id: "far",
            parentId: "main",
            loaderId: "x",
            ...(state.farLoaded ? { url: `${FAR}/ad` } : failed),
          }
          return where === "main"
            ? {
                frameTree: {
                  frame: { id: "main", loaderId: "m", url: PAGE },
                  childFrames: [{ frame: far }],
                },
              }
            : {
                frameTree: {
                  frame: {
                    id: "inner",
                    parentId: "main",
                    loaderId: state.loader,
                    url: "https://www.instagram.com/embed",
                  },
                },
              }
        }
        case "DOM.getFrameOwner":
          return { backendNodeId: params.frameId === "inner" ? FRAME_OWNER : FAR_OWNER }
        case "DOM.getBoxModel":
          return { model: box(params.backendNodeId) }
        case "Accessibility.getFullAXTree":
          if (state.checkFails && where === "inner" && params.depth === 1) {
            throw new Error("Internal error")
          }
          if (where === "main") {
            const [root, ...rest] = NODES.main
            const childIds = [...(root?.childIds ?? []), ...state.extra.map((one) => one.nodeId)]
            return { nodes: [{ ...root, childIds }, ...rest, ...state.extra] }
          }
          return { nodes: NODES.inner }
        case "DOM.resolveNode":
          return { object: { objectId: `${where}:${String(params.backendNodeId)}` } }
        case "Accessibility.getPartialAXTree": {
          const id = Number(params.backendNodeId ?? String(params.objectId).split(":")[1])
          return { nodes: NODES[where].filter((entry) => entry.backendDOMNodeId === id) }
        }
        case "DOM.describeNode": {
          const id = Number(String(params.objectId).split(":")[1])
          if (id === FRAME_OWNER) return { node: { nodeName: "IFRAME", frameId: "inner" } }
          if (id === FAR_OWNER) return { node: { nodeName: "IFRAME", frameId: "far" } }
          return { node: { nodeName: "BUTTON" } }
        }
        case "Runtime.callFunctionOn": {
          const source = String(params.functionDeclaration)
          if (source.includes("scrollIntoView")) {
            return { result: { value: { x: 10, y: 20, reachable: state.reachable } } }
          }
          if (source.includes("querySelector")) {
            return { result: { value: state.signIn && where === "inner" } }
          }
          if (source.includes("elementFromPoint")) {
            const [x = 0] = (params.arguments as { value: number }[]).map(({ value }) => value)
            const id =
              where === "inner" ? CREATE : x >= 500 ? FAR_OWNER : x >= 100 ? FRAME_OWNER : CREATE
            return { result: { objectId: `${where}:${String(state.top ?? id)}` } }
          }
          if (source.includes("dialog")) return { result: {} }
          return source.includes("labels")
            ? { result: { value: ["Ahora no"] } }
            : { result: { objectId: params.objectId } }
        }
        case "Input.dispatchMouseEvent":
          return {}
        default:
          throw new Error(`${method} is not known to work without its domain enabled`)
      }
    }
    const contents = {
      getURL: () => state.url,
      isDestroyed: () => false,
      debugger: {
        isAttached: () => true,
        attach: () => {},
        on: (_name: string, listener: (...args: unknown[]) => void) => listeners.add(listener),
        off: (_name: string, listener: (...args: unknown[]) => void) => listeners.delete(listener),
        sendCommand: async (
          method: string,
          params: Record<string, unknown> = {},
          sessionId?: string,
        ) => {
          sent.push({ method, params, ...(sessionId === undefined ? {} : { sessionId }) })
          if (method === state.hangs) return new Promise(() => {})
          return answer(method, params, sessionId)
        },
      },
    }
    let onDialog: ((dialog: BrowserPageDialog) => void) | undefined
    const released = vi.fn()
    const fixPage = vi.fn()
    const hold = holdPage(scale)
    const host = {
      clientId: "client-a",
      webContents: contents as unknown as WebContents,
      checkDocument: () => undefined,
      signInOpen: () => false,
      fixPage,
      holdPage: () => hold,
      open: () => new Promise(() => {}),
      capture: async ({ page, ready }: CaptureRequest, signal: AbortSignal) => {
        state.captures += 1
        signal.addEventListener("abort", () => {
          state.stopped += 1
        })
        await ready(page)
        state.onCapture()
        const taken = { jpeg: "cGljdHVyZQ==", ...state.size }
        return state.captureHangs ? new Promise(() => {}) : Promise.resolve(taken)
      },
      watchDialogs: (_clientId: string, listener: (dialog: BrowserPageDialog) => void) => {
        onDialog = listener
        return released
      },
    } as unknown as BrowserHost
    const service = createBrowserService({
      host: () => host,
      post: (message) => messages.push(message),
      ...options,
    })
    const call = async (operation: BrowserOperation, args: unknown = {}) => {
      const id = `call-${String(messages.length)}`
      await service.handle({
        type: "browser.call",
        id,
        operation,
        clientId: "client-a",
        arguments: args,
      })
      return answerFor(messages, id)
    }
    const look = async () => {
      const outcome = await call("snapshot")
      if (!outcome.ok || outcome.result.operation !== "snapshot") throw new Error("no snapshot")
      return outcome.result
    }
    const mouse = () =>
      sent
        .filter(({ method }) => method === "Input.dispatchMouseEvent")
        .map(({ params, sessionId }) => [params.type, params.x, params.y, sessionId])
    const dialog = (shown: BrowserPageDialog) => onDialog?.(shown)
    return { call, look, mouse, sent, state, listeners, dialog, released, fixPage, hold }
  }

  const refOf = (nodes: readonly { name: string; ref?: number }[], name: string): number =>
    nodes.find((entry) => entry.name === name)?.ref ?? -1

  it("reads the frame of an allowed origin and only names a foreign one", async () => {
    const page = framedPage()
    const { nodes } = await page.look()
    expect(nodes.map(({ role, name }) => [role, name])).toEqual([
      ["dialog", "Novedades"],
      ["button", "Ahora no"],
      ["button", "Crear"],
      ["frame", FAR],
    ])
    expect(refOf(nodes, "Crear")).toBe(CREATE)
    expect(refOf(nodes, "Ahora no")).not.toBe(CREATE)
    expect(refOf((await page.look()).nodes, "Ahora no")).toBe(refOf(nodes, "Ahora no"))

    expect(
      page.sent.filter(
        ({ method, params }) => method.startsWith("Accessibility.") && params.frameId === "far",
      ),
    ).toEqual([])
    expect(page.listeners.size).toBe(0)
    expect(page.sent.at(-1)).toMatchObject({
      method: "Target.setAutoAttach",
      params: { autoAttach: false },
    })
  })

  it("says which page of Meta its address names, and nothing else of it", async () => {
    const page = framedPage()
    expect((await page.look()).metaAddress).toBeUndefined()
    page.state.url = `${PAGE}/home?business_id=2002&asset_id=1001&token=secret`
    const seen = await page.look()
    expect(seen.url).toBe(`${PAGE}/home`)
    expect(seen.metaAddress).toEqual({ pageId: "1001", businessId: "2002" })
    expect(JSON.stringify(seen)).not.toContain("secret")
  })

  it("can say only whether a security check is still there, without its content", async () => {
    const page = framedPage()
    page.state.extra = [
      node("6", "textbox", "Código de seguridad", 70),
      node("7", "heading", "Confirma tu identidad", 71),
    ]
    const asked = await page.call("snapshot", { checkOnly: true })
    expect(refusalOf(asked).code).toBe("sign_in_open")
    expect(JSON.stringify(asked)).not.toContain("identidad")
    expect(
      page.sent.filter(({ params }) => String(params.functionDeclaration).includes("8192")),
    ).toEqual([])
    page.state.extra = []
    expect(await page.call("snapshot", { checkOnly: true })).toEqual({
      ok: true,
      result: { operation: "snapshot", url: PAGE, nodes: [], truncated: false },
    })
  })

  it("presses inside a frame at its place in the page, and never in another document", async () => {
    const page = framedPage()
    const ref = refOf((await page.look()).nodes, "Ahora no")
    expect((await page.call("click_ref", { ref, name: "Ahora no" })).ok).toBe(true)
    expect(page.mouse()).toEqual([
      ["mouseMoved", 110, 220, undefined],
      ["mousePressed", 110, 220, undefined],
      ["mouseReleased", 110, 220, undefined],
    ])
    page.state.loader = "loader-2"
    const outcome = await page.call("click_ref", { ref, name: "Ahora no" })
    expect(refusalOf(outcome).code).toBe("element_not_found")
    expect(page.mouse()).toHaveLength(3)
  })

  it("presses at the size the page is shown, and holds that size until it ends", async () => {
    const page = framedPage({ scale: 0.25 })
    const ref = refOf((await page.look()).nodes, "Ahora no")
    expect((await page.call("click_ref", { ref, name: "Ahora no" })).ok).toBe(true)
    expect(page.mouse()).toEqual([
      ["mouseMoved", 27.5, 55, undefined],
      ["mousePressed", 27.5, 55, undefined],
      ["mouseReleased", 27.5, 55, undefined],
    ])
    expect(page.hold.release).toHaveBeenCalled()
  })

  it("lets go of the page when the click runs out of time", async () => {
    const page = framedPage({ deadlineMs: 40 })
    await page.look()
    page.state.hangs = "Input.dispatchMouseEvent"
    const click = await page.call("click_ref", { ref: CREATE, name: "Crear" })
    expect(refusalOf(click).code).toBe("timeout")
    expect(page.hold.release).toHaveBeenCalled()
  })

  it("says what covers an element, with its number", async () => {
    const page = framedPage()
    await page.look()
    page.state.reachable = false
    page.state.top = CREATE
    const covered = refusalOf(await page.call("click_ref", { ref: CREATE, name: "Crear" }))
    expect(covered.code).toBe("element_not_found")
    expect(covered.message).toContain('button "Crear" [4]')
    page.state.top = FAR_OWNER
    const far = refusalOf(await page.call("click_ref", { ref: CREATE, name: "Crear" }))
    expect(far.message).toContain(`a frame of ${FAR}`)
    expect(page.mouse()).toEqual([])
  })

  it("does not read, picture or press a page whose frame asks for a password", async () => {
    const page = framedPage()
    page.state.farLoaded = false
    const ref = refOf((await page.look()).nodes, "Ahora no")
    expect((await page.call("picture")).ok).toBe(true)
    page.state.signIn = true
    const point = { captureId: 1, x: 156.8, y: 196 }
    const calls = [
      await page.call("snapshot"),
      await page.call("picture"),
      await page.call("point", point),
      await page.call("click_ref", { ref, name: "Ahora no" }),
      await page.call("click_ref", { ref: CREATE, name: "Crear", x: 10, y: 10 }),
    ]
    expect(calls.map((outcome) => refusalOf(outcome).code)).toEqual(calls.map(() => "sign_in_open"))
    expect(page.state.captures).toBe(1)
    expect(page.mouse()).toEqual([])
  })

  it("only names an allowed frame that could not be checked for a sign-in", async () => {
    const page = framedPage()
    page.state.farLoaded = false
    const ref = refOf((await page.look()).nodes, "Ahora no")
    expect((await page.call("picture")).ok).toBe(true)
    page.state.checkFails = true
    page.sent.length = 0
    const { nodes } = await page.look()
    expect(nodes.map(({ role, name }) => [role, name])).toEqual([
      ["button", "Crear"],
      ["frame", FAR],
      ["frame", "https://www.instagram.com"],
    ])
    const point = await page.call("point", { captureId: 1, x: 156.8, y: 196 })
    expect(refusalOf(point).code).toBe("click_refused")
    const click = await page.call("click_ref", { ref, name: "Ahora no" })
    expect(refusalOf(click).code).toBe("element_not_found")
    expect(refusalOf(await page.call("picture")).code).toBe("document_not_allowed")
    expect(page.state.captures).toBe(1)
    expect(
      page.sent.filter(
        ({ method, sessionId }) => method === "Runtime.callFunctionOn" && sessionId !== undefined,
      ),
    ).toEqual([])
    expect(page.mouse()).toEqual([])
  })

  it("never takes a picture of a page that shows a foreign document", async () => {
    const page = framedPage()
    expect(refusalOf(await page.call("picture")).code).toBe("document_not_allowed")
    expect(page.state.captures).toBe(0)
  })

  it("bounds the picture and finds the element at one of its points", async () => {
    const page = framedPage()
    page.state.farLoaded = false
    const ref = refOf((await page.look()).nodes, "Ahora no")
    expect(await page.call("picture")).toMatchObject({
      ok: true,
      result: { captureId: 1, image: "cGljdHVyZQ==", width: 1568, height: 784 },
    })
    const point = await page.call("point", { captureId: 1, x: 156.8, y: 196 })
    expect(point).toMatchObject({ ok: true, result: { ref, labels: ["Ahora no"] } })
    if (!point.ok || point.result.operation !== "point") throw new Error("no point")
    expect(point.result.x).toBeCloseTo(200)
    expect(point.result.y).toBeCloseTo(250)
    const { x, y } = point.result
    expect((await page.call("click_ref", { ref, name: "Ahora no", x, y })).ok).toBe(true)
    expect(page.mouse()).toHaveLength(3)
    const far = await page.call("point", { captureId: 1, x: 400, y: 196 })
    expect(refusalOf(far).code).toBe("click_refused")
    const other = await page.call("click_ref", { ref: CREATE, name: "Crear", x, y })
    expect(refusalOf(other).code).toBe("element_not_found")
    expect(page.mouse()).toHaveLength(3)
    page.state.view = { ...VIEW, scroll: 40 }
    const stale = await page.call("point", { captureId: 1, x: 10, y: 10 })
    expect(refusalOf(stale).code).toBe("stale_capture")
    expect(refusalOf(stale).message).toContain("(scroll 0 -> 40)")
  })

  it("maps a point back when the picture has more pixels than the page", async () => {
    const page = framedPage()
    page.state.farLoaded = false
    page.state.size = { width: 3000, height: 1500 }
    await page.look()
    await page.call("picture")
    const point = await page.call("point", { captureId: 1, x: 300, y: 375 })
    expect(point).toMatchObject({ ok: true, result: { x: 200, y: 250 } })
  })

  it("waits for the size of the page to settle around the capture", async () => {
    const page = framedPage()
    page.state.farLoaded = false
    const lagging = { ...VIEW, width: 1000, height: 600 }
    page.state.passing = [VIEW, lagging, lagging]
    page.state.onCapture = () => {
      page.state.passing = [lagging, lagging]
    }
    expect(await page.call("picture")).toMatchObject({ ok: true, result: { captureId: 1 } })
    const point = await page.call("point", { captureId: 1, x: 156.8, y: 196 })
    expect(point.ok).toBe(true)
  })

  it.each([
    ["scroll 0 -> 40", { scroll: 40 }],
    ["size 2000x1000 -> 1000x600", { width: 1000, height: 600 }],
    ["document", { document: 2 }],
    ["address", { address: "https://business.facebook.com/secret" }],
  ])("refuses a picture of a page that changed: %s", async (reason, change) => {
    const page = framedPage()
    page.state.farLoaded = false
    page.state.onCapture = () => {
      page.state.view = { ...VIEW, ...change }
    }
    const refused = refusalOf(await page.call("picture"))
    expect(refused.code).toBe("stale_capture")
    expect(refused.message).toContain(`(${reason})`)
    expect(refused.message).not.toContain("secret")
    const point = await page.call("point", { captureId: 1, x: 10, y: 10 })
    expect(refusalOf(point).code).toBe("stale_capture")
  })

  it("goes on without a picture when the capture never answers", async () => {
    const page = framedPage({ captureMs: 20 })
    page.state.farLoaded = false
    page.state.captureHangs = true
    const refused = refusalOf(await page.call("picture"))
    expect(refused.code).toBe("input_failed")
    expect(refused.message).toContain("list of elements")
    expect(page.state.stopped).toBe(1)
    expect(page.listeners.size).toBe(0)
    const point = await page.call("point", { captureId: 1, x: 10, y: 10 })
    expect(refusalOf(point).code).toBe("stale_capture")
    expect((await page.look()).nodes.length).toBeGreaterThan(0)
    page.state.captureHangs = false
    expect(await page.call("picture")).toMatchObject({ ok: true, result: { captureId: 1 } })
  })

  it("stops the capture when the deadline of the call comes first", async () => {
    const page = framedPage({ deadlineMs: 20 })
    page.state.farLoaded = false
    page.state.captureHangs = true
    expect(refusalOf(await page.call("picture")).code).toBe("timeout")
    await tick()
    expect(page.state.stopped).toBe(1)
    expect(page.listeners.size).toBe(0)
    const point = await page.call("point", { captureId: 1, x: 10, y: 10 })
    expect(refusalOf(point).code).toBe("stale_capture")
  })

  it.each([
    ["snapshot", "Page.getFrameTree", {}],
    ["picture", "Page.getFrameTree", {}],
    ["point", "DOM.describeNode", { captureId: 1, x: 156.8, y: 196 }],
    ["click_ref", "Input.dispatchMouseEvent", { name: "Ahora no" }],
    ["type_ref", "Runtime.callFunctionOn", { name: "Ahora no", text: "Hola" }],
  ] as const)(
    "releases the frames of %s when %s never answers",
    async (operation, method, args) => {
      const page = framedPage({ deadlineMs: 50 })
      page.state.farLoaded = false
      const ref = refOf((await page.look()).nodes, "Ahora no")
      expect((await page.call("picture")).ok).toBe(true)
      page.state.hangs = method
      expect(refusalOf(await page.call(operation, { ref, ...args })).code).toBe("timeout")
      expect(page.listeners.size).toBe(0)
      expect(page.sent.at(-1)).toMatchObject({
        method: "Target.setAutoAttach",
        params: { autoAttach: false },
      })
    },
  )

  it("answers the dialogs of the browser with the next look, until the job ends", async () => {
    const page = framedPage()
    expect((await page.call("dialogs", { watch: true })).ok).toBe(true)
    expect(page.fixPage).toHaveBeenLastCalledWith("client-a")
    const alert = { type: "alert", message: "Hola" } as const
    page.dialog(alert)
    expect((await page.look()).answered).toEqual([alert])
    expect((await page.look()).answered).toBeUndefined()
    const leaving = page.call("navigate", { url: PAGE })
    await tick()
    page.dialog({ type: "beforeunload", message: "" })
    expect(refusalOf(await leaving).code).toBe("load_failed")
    expect(page.released).not.toHaveBeenCalled()
    await page.call("dialogs", { watch: false })
    expect(page.released).toHaveBeenCalledOnce()
    expect(page.fixPage).toHaveBeenLastCalledWith(undefined)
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
    "picture",
    "point",
    "dialogs",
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
