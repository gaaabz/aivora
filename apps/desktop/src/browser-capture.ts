import {
  BRAND_KINDS,
  type CapturedPost,
  type CaptureGap,
  type CaptureOutcome,
  isClientId,
  LIBRARY_LIMITS,
  postLink,
  type SocialNetwork,
  socialNetwork,
} from "@aivora/contracts"
import type { WebContents } from "electron"
import type { BrowserHost } from "./browser-host.ts"
import { SIGN_IN_FIELDS, send, withinDeadline } from "./browser-service.ts"
import type { FittableImage } from "./image-fit.ts"

const CAPTURE_WORLD = 1255
const CAPTURE_MS = 12_000
const ATTEMPTS = 2
const MAX_SCALE = 4
const MAX_POSTS = 24
const MIN_POST_WIDTH = 0.4
const DOMINANT = 1.8
const PHOTO_LINK = /\/photos?[/?]/
const DESCRIBED_BY_NETWORK =
  /^(photo|foto|image|imagen|video|vídeo)\b|\b(may be|puede ser) (an?|una?) /i
const QUOTED = /[:.]\s*["“]([\s\S]+)["”]\.?\s*$/

const CAPTIONS: Readonly<Record<SocialNetwork, string>> = {
  instagram: "h1",
  facebook:
    '[data-ad-preview="message"],[data-ad-comet-preview="message"],[data-ad-rendering-role="story_message"]',
  tiktok: '[data-e2e$="video-desc"]',
}

const HIDE_FIELDS =
  "input,textarea,select,[contenteditable],[role=textbox]{opacity:0!important;transition:none!important}"

const CHANGED = "El navegador cambió. Vuelve a pulsar cuando veas la publicación."
const NOT_A_POST = "Abre una publicación o un perfil de Instagram, Facebook o TikTok."
const SIGN_IN = "Termina de iniciar sesión y vuelve a pulsar."
const PRIVATE = "Hay una conversación abierta en la página. Ciérrala y vuelve a pulsar."
const MOVED = "La página se movió mientras se guardaba. Espera a que pare y vuelve a pulsar."
const FAILED = "No se pudo capturar la página. Inténtalo de nuevo."

export interface PageBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PageText {
  readonly text: string
  readonly more: boolean
}

export interface PageMedia {
  readonly box: PageBox
  readonly whole: boolean
  readonly density: number
  readonly href: string
  readonly alt: string
  readonly scope: number
}

export interface PageRead {
  readonly signIn: boolean
  readonly private: boolean
  readonly width: number
  readonly height: number
  readonly scrollX: number
  readonly scrollY: number
  readonly ratio: number
  readonly media: readonly PageMedia[]
  readonly scopes: readonly (PageText & { readonly links: readonly string[] })[]
  readonly caption: PageText
  readonly about: { readonly url: string; readonly texts: readonly string[] }
}

export interface ChosenPost extends Omit<CapturedPost, "image"> {
  readonly box: PageBox
  readonly density: number
}

export interface ChosenPosts {
  readonly choose: boolean
  readonly posts: readonly ChosenPost[]
}

function readExpression(network: SocialNetwork): string {
  return `(() => {
  const CAPTION = ${JSON.stringify(CAPTIONS[network])}
  const ARTICLE = "article,[role=article]"
  const PUBLIC = "main,[role=main],[role=complementary],[role=search]," + ARTICLE
  const SKIP = "button,[role=button],input,textarea,select,[contenteditable],[role=textbox],script,style"
  const NONE = { text: "", more: false }
  const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
  const meet = (a, b) => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  })
  const area = (box) => Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top)
  const shown = (element) =>
    area(element.getBoundingClientRect()) > 0 && element.checkVisibility({ visibilityProperty: true })
  const onScreen = (element) => shown(element) && area(meet(element.getBoundingClientRect(), screen)) > 0
  const readText = (root) => {
    let text = ""
    let more = false
    const line = () => {
      if (text !== "" && !text.endsWith("\\n")) text += "\\n"
    }
    const walk = (node, keep) => {
      if (text.length > 8000) return
      if (node.nodeType === Node.TEXT_NODE) {
        text += keep ? node.data : node.data.replace(/\\s+/g, " ")
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      if (node.tagName === "BR") {
        text += "\\n"
        return
      }
      if (node !== root && node.matches(SKIP)) {
        more = true
        return
      }
      if (node.tagName === "IMG") {
        if (node.alt.length <= 12) text += node.alt
        return
      }
      const style = getComputedStyle(node)
      if (style.display === "none" || style.visibility === "hidden") return
      const block = !style.display.startsWith("inline") && style.display !== "contents"
      if (block) line()
      for (const child of node.childNodes) walk(child, style.whiteSpace.startsWith("pre"))
      if (block) line()
    }
    walk(root, false)
    return { text, more }
  }
  const captionIn = (root, single) => {
    const found = [...root.querySelectorAll(CAPTION)].filter(
      (element) => shown(element) && element.closest("[contenteditable],[role=textbox]") === null,
    )
    return found.length === 0 || (single && found.length > 1) ? NONE : readText(found[0])
  }
  const scopes = []
  const scopeOf = (element) => {
    const root = element.closest(ARTICLE) ?? element.closest("[role=dialog]")
    if (root === null) return -1
    if (!scopes.includes(root)) scopes.push(root)
    return scopes.indexOf(root)
  }
  const sameTile = (element, full, x, y) => {
    const hit = document.elementFromPoint(x, y)
    if (hit === null) return false
    let tile = element
    for (let step = 0; step < 6 && tile !== null; step += 1) {
      if (area(tile.getBoundingClientRect()) > area(full) * 1.6) return false
      if (tile.contains(hit)) return true
      tile = tile.parentElement
    }
    return false
  }
  const pixelsOf = (element) => {
    const width = element.naturalWidth ?? element.videoWidth ?? 0
    const height = element.naturalHeight ?? element.videoHeight ?? 0
    const loaded = (element.srcset ?? "").split(/,\\s+/).map((entry) => entry.trim().split(/\\s+/))
      .find(([source]) => source !== "" && new URL(source, document.baseURI).href === element.currentSrc)
    const real = /^(\\d+)w$/.exec(loaded?.[1] ?? "")?.[1]
    return real === undefined || width === 0
      ? { width, height }
      : { width: Number(real), height: (Number(real) * height) / width }
  }
  const pictures = [...document.querySelectorAll("img,video")]
  for (const link of document.querySelectorAll("a[href]")) {
    if (link.querySelector("img,video") !== null || !onScreen(link)) continue
    const painted = [link, ...link.querySelectorAll("*")].find((element) =>
      getComputedStyle(element).backgroundImage.startsWith("url("),
    )
    if (painted !== undefined) pictures.push(painted)
  }
  const media = []
  for (const element of pictures) {
    const full = element.getBoundingClientRect()
    if (full.width < 80 || full.height < 80 || !shown(element)) continue
    let tile = full
    let view = screen
    for (let up = element.parentElement; up !== null && up !== document.body; up = up.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(up)
      if (overflowX === "visible" && overflowY === "visible") continue
      const box = up.getBoundingClientRect()
      if (/auto|scroll/.test(overflowX + overflowY)) view = meet(view, box)
      else tile = meet(tile, box)
    }
    const box = meet(tile, view)
    const width = box.right - box.left
    const height = box.bottom - box.top
    if (width < 80 || height < 80) continue
    const at = (x, y) => sameTile(element, full, box.left + width * x, box.top + height * y)
    if (!at(0.5, 0.5)) continue
    const corners = at(0.05, 0.05) && at(0.95, 0.05) && at(0.05, 0.95) && at(0.95, 0.95)
    const pixels = pixelsOf(element)
    media.push({
      box: { x: box.left, y: box.top, width, height },
      whole: corners && area(box) >= area(tile) * 0.97,
      density: Math.min(pixels.width / full.width, pixels.height / full.height),
      href: element.closest("a[href]")?.href ?? "",
      alt: element.getAttribute("alt") ?? "",
      scope: scopeOf(element),
    })
  }
  const meta = (name) => document.querySelector('meta[property="og:' + name + '"]')?.content ?? ""
  return {
    signIn: [...document.querySelectorAll(${JSON.stringify(SIGN_IN_FIELDS)})].some(onScreen),
    private: [...document.querySelectorAll("[contenteditable=true],[role=textbox]")].some(
      (field) =>
        onScreen(field) &&
        field.closest(PUBLIC) === null &&
        !field.closest("[role=dialog]")?.querySelector(ARTICLE),
    ),
    width: innerWidth,
    height: innerHeight,
    scrollX,
    scrollY,
    ratio: devicePixelRatio,
    media,
    scopes: scopes.map((root) => ({
      ...captionIn(root, false),
      links: [...root.querySelectorAll("a[href]")].slice(0, 200).map((link) => link.href),
    })),
    caption: captionIn(document, true),
    about: { url: meta("url"), texts: [meta("title"), meta("description")] },
  }
})()`
}

const NOTHING: PageText = { text: "", more: false }
const areaOf = ({ width, height }: PageBox): number => width * height

function cleanPageText({ text, more }: PageText): { readonly text: string; readonly cut: boolean } {
  const { length } = BRAND_KINDS.reference
  const clean = text
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return {
    text: clean
      .slice(0, length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trim(),
    cut: clean.length > length || (more && /(…|\.{3})$/.test(clean)),
  }
}

export function choosePosts(network: SocialNetwork, url: string, page: PageRead): ChosenPosts {
  const opened = postLink(url)

  function describe(media: PageMedia | undefined): Pick<ChosenPost, "text" | "link" | "gaps"> {
    const scope = page.scopes[media?.scope ?? -1]
    const own = postLink(media?.href)
    const near = scope?.links.map(postLink).filter((link) => link !== undefined) ?? []
    const link =
      (own !== undefined && !PHOTO_LINK.test(own) ? own : undefined) ??
      opened ??
      near.find((candidate) => !PHOTO_LINK.test(candidate)) ??
      own ??
      near[0]
    const about = postLink(page.about.url) === opened ? page.about.texts : []
    const quoted = about.map((text) => QUOTED.exec(text)?.[1]).find((text) => text !== undefined)
    const alt = media?.alt ?? ""
    const sources: readonly PageText[] = [
      scope ?? NOTHING,
      ...(link !== undefined && link === opened
        ? [page.caption, { text: quoted ?? "", more: true }]
        : []),
      network === "instagram" && own !== undefined && !DESCRIBED_BY_NETWORK.test(alt)
        ? { text: alt, more: true }
        : NOTHING,
    ]
    const { text, cut } = cleanPageText(sources.find((source) => source.text.trim()) ?? NOTHING)
    const gaps: CaptureGap[] = [
      ...(media === undefined ? (["image"] as const) : []),
      ...(media?.whole === false ? (["whole"] as const) : []),
      ...(text === "" ? (["text"] as const) : cut ? (["rest"] as const) : []),
      ...(link === undefined ? (["link"] as const) : []),
    ]
    return { text, ...(link === undefined ? {} : { link }), gaps }
  }

  const largest = [...page.media].sort((one, other) => areaOf(other.box) - areaOf(one.box))
  const best = largest[0]
  const tiles = new Map<string, PageMedia>()
  for (const media of largest) {
    const link = postLink(media.href)
    if (link !== undefined && !tiles.has(link)) tiles.set(link, media)
  }
  const [first] = tiles.values()
  const onePost =
    network === "facebook" &&
    first !== undefined &&
    first.scope !== -1 &&
    [...tiles.values()].every(({ scope }) => scope === first.scope)
  if (
    best !== undefined &&
    first !== undefined &&
    tiles.size > 1 &&
    !onePost &&
    areaOf(best.box) < areaOf(first.box) * DOMINANT
  ) {
    const posts = page.media
      .filter((media) => [...tiles.values()].includes(media))
      .slice(0, MAX_POSTS)
      .map((media) => ({ box: media.box, density: media.density, ...describe(media) }))
    return { choose: true, posts }
  }
  const media =
    best !== undefined && (best.box.width >= page.width * MIN_POST_WIDTH || best === first)
      ? best
      : undefined
  const screen = { x: 0, y: 0, width: page.width, height: page.height }
  return {
    choose: false,
    posts: [
      { box: media?.box ?? screen, density: media?.density ?? page.ratio, ...describe(media) },
    ],
  }
}

async function takePictures(
  contents: WebContents,
  page: PageRead,
  posts: readonly ChosenPost[],
  decode: (data: Buffer) => FittableImage,
): Promise<readonly string[]> {
  const x = Math.min(...posts.map(({ box }) => box.x))
  const y = Math.min(...posts.map(({ box }) => box.y))
  const width = Math.max(...posts.map(({ box }) => box.x + box.width)) - x
  const height = Math.max(...posts.map(({ box }) => box.y + box.height)) - y
  const side = Math.max(...posts.flatMap(({ box }) => [box.width, box.height])) * page.ratio
  const wanted = Math.max(...posts.map(({ density }) => density)) / page.ratio
  const scale = Math.min(Math.max(1, wanted), MAX_SCALE, (LIBRARY_LIMITS.storedSide - 2) / side)
  const { data } = await send<{ data: string }>(contents, "Page.captureScreenshot", {
    format: "png",
    clip: { x: x + page.scrollX, y: y + page.scrollY, width, height, scale },
  })
  const image = decode(Buffer.from(data, "base64"))
  const size = image.getSize()
  if (image.isEmpty()) throw new Error("the page gave no picture")
  const zoom = size.width / width
  return posts.map(({ box }) => {
    const left = Math.round((box.x - x) * zoom)
    const top = Math.round((box.y - y) * zoom)
    return image
      .crop({
        x: left,
        y: top,
        width: Math.min(Math.round(box.width * zoom), size.width - left),
        height: Math.min(Math.round(box.height * zoom), size.height - top),
      })
      .toPNG()
      .toString("base64")
  })
}

export interface BrowserCaptureOptions {
  readonly host: () =>
    | Pick<BrowserHost, "clientId" | "webContents" | "checkDocument" | "signInOpen">
    | undefined
  readonly decode: (data: Buffer) => FittableImage
}

export function createBrowserCapture({
  host,
  decode,
}: BrowserCaptureOptions): (clientId: unknown) => Promise<CaptureOutcome> {
  const refuse = (message: string): CaptureOutcome => ({ ok: false, message })

  async function capture(clientId: unknown): Promise<CaptureOutcome> {
    const view = host()
    const contents = view?.webContents
    if (!isClientId(clientId) || contents === undefined || view?.clientId !== clientId) {
      return refuse(CHANGED)
    }
    const url = contents.getURL()
    const network = socialNetwork(url)
    if (network === undefined || view.checkDocument(url) !== undefined) return refuse(NOT_A_POST)
    if (view.signInOpen()) return refuse(SIGN_IN)

    const read = async (): Promise<PageRead> =>
      (await contents.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD, [
        { code: readExpression(network) },
      ])) as PageRead
    const sameView = (): boolean =>
      host()?.webContents === contents && host()?.clientId === clientId && contents.getURL() === url

    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const page = await read()
      if (page.signIn) return refuse(SIGN_IN)
      if (page.private) return refuse(PRIVATE)
      const { choose, posts } = choosePosts(network, url, page)
      const style = await contents.insertCSS(HIDE_FIELDS, { cssOrigin: "user" })
      let images: readonly string[]
      try {
        images = await takePictures(contents, page, posts, decode)
      } finally {
        await contents.removeInsertedCSS(style).catch(() => undefined)
      }
      const after = await read()
      if (!sameView()) return refuse(CHANGED)
      if (after.private) return refuse(PRIVATE)
      if (JSON.stringify(choosePosts(network, url, after)) !== JSON.stringify({ choose, posts })) {
        continue
      }
      return {
        ok: true,
        network,
        choose,
        posts: posts.map(({ box: _box, density: _density, ...post }, index) => ({
          ...post,
          image: images[index] ?? "",
        })),
      }
    }
    return refuse(MOVED)
  }

  return (clientId) =>
    withinDeadline(
      capture(clientId).catch(() => refuse(FAILED)),
      CAPTURE_MS,
      () => refuse(FAILED),
    )
}
