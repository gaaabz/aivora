import type {
  BrowserAgentPage,
  BrowserAgentResult,
  BrowserAgentTarget,
  BrowserAgentUse,
  BrowserDeniedCode,
  BrowserOutcome,
  CaptureOutcome,
} from "@aivora/contracts"
import type { WebContents } from "electron"
import { type ClickTarget, clickProblem, isReadablePage } from "./browser-click-guard.ts"
import type { BrowserHost } from "./browser-host.ts"
import { recordedUrl } from "./browser-policy.ts"
import { type CallLifecycle, SIGN_IN_FIELDS, send } from "./browser-service.ts"
import { type AxNode, axText } from "./browser-snapshot.ts"

const AGENT_WORLD = 1309
const MAX_TEXT = 12_000
const SCROLL_SHARE = 0.8
const JPEG_QUALITY = 75

const CAPTCHA =
  /captcha|no soy un robot|not a robot|security check|(control|comprobacion|verificacion) de seguridad|confirma(r)? (tu|que|la) (identidad|eres|cuenta)|confirm (your identity|it.s you)|verify your (identity|account)|verifica(r)? tu (identidad|cuenta)|codigo de (verificacion|seguridad)|(security|verification|login) code/
const LIMITED =
  /temporarily (blocked|restricted|limited)|bloque\w* temporal|temporalmente (bloquead|restringid|limitad)|restringi\w* temporal|unusual (activity|login)|actividad (inusual|sospechosa)|automated (behavio|activity)|(comportamiento|actividad) automatizad|try again later|(intentalo|vuelve a intentarlo|intentar\w*)( de nuevo)? mas tarde|limit how often|limitamos la frecuencia|too many requests|demasiadas (solicitudes|peticiones)|http error 429/

const READ_PAGE = `(() => {
  const shown = (element) => {
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight &&
      box.right > 0 && box.left < innerWidth &&
      element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  }
  const signIn = document.querySelector(${JSON.stringify(SIGN_IN_FIELDS)}) !== null
  const captcha = [...document.querySelectorAll('iframe[src*="captcha" i],iframe[src*="arkoselabs" i],[id*="captcha" i],[class*="captcha" i]')]
    .some((element) => {
      const box = element.getBoundingClientRect()
      return box.width >= 200 && box.height >= 100 && shown(element)
    })
  const body = document.body?.innerText ?? ""
  const notices = [...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=alert],h2")]
    .filter((element) => shown(element) &&
      element.closest("article,[role=article]") === null &&
      element.querySelector("article,[role=article]") === null)
    .slice(0, 20)
    .map((element) => element.innerText.slice(0, 400))
  if (body.length < 600) notices.push(body)
  let scroll = scrollY
  for (const element of document.querySelectorAll("*")) scroll += element.scrollTop
  return {
    signIn,
    captcha,
    failed: location.protocol === "chrome-error:",
    notices,
    mark: [location.href, performance.timeOrigin, Math.round(scroll), innerWidth, innerHeight].join(" "),
    x: scrollX,
    y: scrollY,
    width: innerWidth,
    height: innerHeight,
    ratio: devicePixelRatio,
  }
})()`

const READ_TEXT = `(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let text = ""
  let line = NaN
  while (walker.nextNode()) {
    const node = walker.currentNode
    const words = node.data.replace(/\\s+/g, " ").trim()
    const parent = node.parentElement
    if (words === "" || parent === null) continue
    range.selectNodeContents(node)
    const box = range.getBoundingClientRect()
    if (box.width === 0 || box.height === 0 || box.bottom <= 0 || box.top >= innerHeight) continue
    if (box.right <= 0 || box.left >= innerWidth) continue
    if (parent.closest("script,style,noscript,textarea,select,[contenteditable],[role=textbox]")) continue
    if (!parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
    text += (text === "" ? "" : Math.abs(box.top - line) < 4 ? " " : "\\n") + words
    line = box.top
    if (text.length > ${String(MAX_TEXT)}) return { text: text.slice(0, ${String(MAX_TEXT)}), truncated: true }
  }
  return { text, truncated: false }
})()`

const HIT = `const hitAt = (x, y) => {
  let hit = document.elementFromPoint(x, y)
  while (hit !== null && hit.shadowRoot !== null) {
    const inner = hit.shadowRoot.elementFromPoint(x, y)
    if (inner === null || inner === hit) break
    hit = inner
  }
  return hit
}
const actionAt = (x, y) => hitAt(x, y)?.closest(
  'a,button,input,textarea,select,label,summary,option,iframe,embed,object,[contenteditable],[onclick],[tabindex]:not([tabindex="-1"]),[role=button],[role=link],[role=tab],[role^=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=textbox],[role=searchbox],[role=combobox],[role=slider],[role=spinbutton],[role=treeitem],[role=gridcell]',
) ?? null`

const DESCRIBE = `function (x, y) {
  ${HIT}
  const labels = []
  for (let at = hitAt(x, y); at !== null && at !== this; at = at.parentElement) {
    for (const name of ["aria-label", "title", "alt"]) labels.push(at.getAttribute(name) ?? "")
  }
  labels.push((this.innerText ?? "").slice(0, 200))
  return {
    labels,
    link: this.tagName === "A" && !(this.getAttribute("href") ?? "#").startsWith("#") ? String(this.href) : "",
    field: this.matches("input,textarea,select,label,option,iframe,embed,object,[contenteditable]"),
  }
}`

const STILL_THERE = `function (x, y) {
  ${HIT}
  return actionAt(x, y) === this
}`

interface PageRead {
  readonly signIn: boolean
  readonly captcha: boolean
  readonly failed: boolean
  readonly notices: readonly string[]
  readonly mark: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly ratio: number
}

interface Seen {
  readonly page: BrowserAgentPage
  readonly read?: PageRead
}

export interface BrowserAgentOptions {
  readonly host: () => BrowserHost | undefined
  readonly capture: (clientId: unknown) => Promise<CaptureOutcome>
  readonly onUse: (use: BrowserAgentUse | null) => void
}

export interface BrowserAgent {
  run(args: unknown, clientId: string | undefined, call: CallLifecycle): Promise<BrowserOutcome>
  personClosed(): void
  release(): void
}

function refuse(code: BrowserDeniedCode, message: string): BrowserOutcome {
  return { ok: false, refusal: { code, operation: "agent", message } }
}

function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
}

async function inPage(contents: WebContents, code: string): Promise<unknown> {
  return contents.executeJavaScriptInIsolatedWorld(AGENT_WORLD, [{ code }])
}

async function callOn(
  contents: WebContents,
  objectId: string,
  source: string,
  x: number,
  y: number,
): Promise<unknown> {
  const answer = await send<{ result?: { value?: unknown } }>(contents, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: source,
    arguments: [{ value: x }, { value: y }],
    returnByValue: true,
  })
  return answer.result?.value
}

async function see(host: BrowserHost, contents: WebContents | undefined): Promise<Seen> {
  if (contents === undefined) return { page: "none" }
  if (host.signInOpen()) return { page: "sign_in" }
  const url = contents.getURL()
  if (url === "" || url === "about:blank") return { page: "none" }
  const read = (await inPage(contents, READ_PAGE)) as PageRead
  if (read.signIn || host.signInOpen()) return { page: "sign_in" }
  const notices = read.notices.map(plain)
  if (read.captcha || notices.some((text) => CAPTCHA.test(text))) return { page: "captcha" }
  if (notices.some((text) => LIMITED.test(text))) return { page: "limited" }
  if (read.failed) return { page: "none" }
  if (host.checkDocument(url) !== undefined || !isReadablePage(url)) {
    return { page: "not_readable" }
  }
  return { page: "ready", read }
}

export function createBrowserAgent(options: BrowserAgentOptions): BrowserAgent {
  let use: BrowserAgentUse | undefined
  let closed = false
  let issued = 0
  let last: { readonly id: number; readonly mark: string; readonly of: WebContents } | undefined

  function release(): void {
    const used = use !== undefined
    use = undefined
    closed = false
    last = undefined
    if (used) options.onUse(null)
  }

  async function look(
    host: BrowserHost,
    contents: WebContents,
    { read }: Seen,
  ): Promise<Seen & Pick<BrowserAgentResult, "look">> {
    if (read === undefined) return { page: "none" }
    const text = (await inPage(contents, READ_TEXT)) as { text: string; truncated: boolean }
    const { data } = await send<{ data: string }>(contents, "Page.captureScreenshot", {
      format: "jpeg",
      quality: JPEG_QUALITY,
      clip: {
        x: read.x,
        y: read.y,
        width: read.width,
        height: read.height,
        scale: 1 / read.ratio,
      },
    })
    const after = await see(host, contents)
    if (after.read === undefined) return after
    issued += 1
    last = { id: issued, mark: read.mark, of: contents }
    const { width, height } = read
    return { ...after, look: { captureId: issued, image: data, width, height, ...text } }
  }

  async function click(
    host: BrowserHost,
    contents: WebContents,
    seen: Seen,
    args: Record<string, unknown>,
    stopped: () => boolean,
  ): Promise<BrowserAgentTarget | BrowserOutcome> {
    const { captureId, x, y } = args
    const { read } = seen
    if (
      read === undefined ||
      last === undefined ||
      last.id !== captureId ||
      last.of !== contents ||
      last.mark !== read.mark
    ) {
      return refuse("stale_capture", "La página cambió desde esa captura. Mira otra vez.")
    }
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !(x >= 0 && x < read.width && y >= 0 && y < read.height)
    ) {
      return refuse("invalid_arguments", "Ese punto está fuera de la captura.")
    }
    const { result } = await send<{ result: { objectId?: string } }>(contents, "Runtime.evaluate", {
      expression: `(() => { ${HIT}; return actionAt(${String(x)}, ${String(y)}) })()`,
    })
    const { objectId } = result
    if (objectId === undefined) {
      return refuse("click_refused", "En ese punto no hay ningún enlace ni botón.")
    }
    const { nodes } = await send<{ nodes: readonly AxNode[] }>(
      contents,
      "Accessibility.getPartialAXTree",
      { objectId, fetchRelatives: false },
    )
    const facts = (await callOn(contents, objectId, DESCRIBE, x, y)) as {
      labels: readonly string[]
      link: string
      field: boolean
    }
    const target: ClickTarget = {
      role: axText(nodes[0]?.role),
      name: axText(nodes[0]?.name),
      labels: facts.labels,
      field: facts.field,
      ...(facts.link === "" ? {} : { link: facts.link }),
    }
    const problem = clickProblem(target)
    if (problem !== undefined) return refuse("click_refused", problem)
    const point = { x, y, button: "left", clickCount: 1 }
    await send(contents, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" })
    if ((await callOn(contents, objectId, STILL_THERE, x, y)) !== true) {
      return refuse("stale_capture", "La página se movió antes del clic. Mira otra vez.")
    }
    if (stopped() || host.signInOpen()) {
      return refuse("timeout", "El clic se canceló antes de pulsar.")
    }
    last = undefined
    await send(contents, "Input.dispatchMouseEvent", { type: "mousePressed", ...point })
    await send(contents, "Input.dispatchMouseEvent", { type: "mouseReleased", ...point })
    const { role, name, link } = target
    return { role, name, ...(link === undefined ? {} : { link: recordedUrl(link) }) }
  }

  async function run(
    args: unknown,
    clientId: string | undefined,
    call: CallLifecycle,
  ): Promise<BrowserOutcome> {
    const host = options.host()
    if (host === undefined) return refuse("browser_unavailable", "El navegador no está disponible.")
    const fields = (args ?? {}) as Record<string, unknown>
    const { action, threadId, url } = fields
    if (clientId === undefined || typeof threadId !== "string") {
      return refuse("invalid_arguments", "La petición no es válida.")
    }
    const contents = host.clientId === clientId ? host.webContents : undefined
    const answer = (extra: Partial<BrowserAgentResult> & Seen): BrowserOutcome => {
      const { read: _read, ...rest } = extra
      return {
        ok: true,
        result: {
          operation: "agent",
          url: recordedUrl(contents?.isDestroyed() === false ? contents.getURL() : ""),
          visible: host.showing(clientId),
          allowed: typeof url !== "string" || host.allows(url, clientId),
          ...rest,
        },
      }
    }
    if (action === "release") {
      if (use?.threadId === threadId) release()
      return answer({ page: "none" })
    }
    if (fields.start === true && use?.threadId !== threadId) release()
    if (closed) return refuse("browser_closed", "La persona cerró el navegador.")
    if (use === undefined) {
      if (fields.start !== true) {
        return refuse("browser_unavailable", "Abre primero una página en el navegador.")
      }
      use = { clientId, threadId }
      options.onUse(use)
    }
    if (use.threadId !== threadId || use.clientId !== clientId) {
      return refuse("browser_unavailable", "Otra conversación está usando el navegador.")
    }
    const stopped = (): boolean => call.abandoned || closed || use?.threadId !== threadId
    if (!host.showing(clientId)) {
      if (action !== "state") return refuse("not_visible", "La persona no ve el navegador.")
      options.onUse(use)
      return answer({ page: "none" })
    }

    if (action === "open") {
      if (typeof url !== "string" || !isReadablePage(url)) {
        return refuse(
          "page_not_readable",
          "El navegador solo abre páginas públicas de Instagram, Facebook y TikTok, nunca mensajes, ajustes ni pantallas para publicar.",
        )
      }
      if (!host.allows(url, clientId)) {
        return refuse("origin_not_allowed", "Esta red no está permitida para el cliente.")
      }
      last = undefined
      use = { clientId, threadId, url: recordedUrl(url) }
      options.onUse(use)
      const opened = await host.open(url, clientId)
      if (stopped()) return refuse("browser_closed", "La persona cerró el navegador.")
      return opened.ok
        ? answer({ page: "none" })
        : refuse("load_failed", "La página no terminó de cargar.")
    }

    const seen = await see(host, contents)
    if (action === "state" || seen.read === undefined || contents === undefined) return answer(seen)
    if (stopped()) return refuse("timeout", "La acción se canceló.")
    switch (action) {
      case "look":
        return answer(await look(host, contents, seen))
      case "click": {
        const clicked = await click(host, contents, seen, fields, stopped)
        return "ok" in clicked ? clicked : answer({ page: "none", clicked })
      }
      case "scroll": {
        last = undefined
        const { width, height } = seen.read
        const step = Math.round(height * SCROLL_SHARE)
        await send(contents, "Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: Math.round(width / 2),
          y: Math.round(height / 2),
          deltaX: 0,
          deltaY: fields.direction === "up" ? -step : step,
        })
        return answer({ page: "ready" })
      }
      case "back":
        if (!contents.navigationHistory.canGoBack()) {
          return refuse("load_failed", "No hay una página anterior.")
        }
        last = undefined
        contents.navigationHistory.goBack()
        return answer({ page: "none" })
      case "posts": {
        const posts = await options.capture(clientId)
        const after = await see(host, contents)
        return answer(after.page === "ready" ? { ...after, posts } : after)
      }
      default:
        return refuse("invalid_arguments", "Esta acción no existe.")
    }
  }

  return {
    run,
    personClosed() {
      if (use === undefined) return
      closed = true
      last = undefined
      options.onUse(null)
    },
    release,
  }
}
