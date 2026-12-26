import { isWebUrl, mediaName } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import type { Downloaded } from "./web-download.ts"

const MIN_SIDE = 100
const TAG = /<(img|meta|base)\b([^>]*)>/gi
const ATTRIBUTE = /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g
const SHARED = /^(og:image(:url|:secure_url)?|twitter:image(:src)?)$/i
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
}

export interface PageImage {
  readonly url: string
  readonly alt?: string
  readonly width?: number
  readonly height?: number
}

function decoded(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,4}));/gi,
    (whole, dec, hex, name) => {
      if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole
      const code = dec === undefined ? Number.parseInt(hex, 16) : Number(dec)
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole
    },
  )
}

function textOf({ body, type }: Downloaded): string {
  const head = `${type} ${body.toString("latin1", 0, 2048)}`
  const charset = /charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8"
  try {
    return new TextDecoder(charset).decode(body)
  } catch {
    return body.toString("utf8")
  }
}

function attributesOf(tag: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>()
  for (const [, name = "", double, single, bare] of tag.matchAll(ATTRIBUTE)) {
    const key = name.toLowerCase()
    if (!found.has(key)) found.set(key, decoded(double ?? single ?? bare ?? "").trim())
  }
  return found
}

function largest(srcset: string | undefined): { readonly url: string; readonly width?: number } {
  const options = (srcset ?? "").split(/,\s+/).map((option) => {
    const [url = "", size = ""] = option.trim().split(/\s+/)
    return { url, size: Number.parseFloat(size) || 1, wide: size.endsWith("w") }
  })
  const best = options.reduce((most, option) => (option.size > most.size ? option : most))
  return { url: best.url, ...(best.wide ? { width: best.size } : {}) }
}

function sideOf(value: string | undefined): number | undefined {
  return /^\d{1,5}(px)?$/.test(value ?? "") ? Number.parseInt(value as string, 10) : undefined
}

export function pageImages(page: Downloaded): readonly PageImage[] {
  if (!/html/i.test(page.type)) {
    throw new AgentToolError(
      "not_a_page",
      "Esa dirección no es una página web. Si es una imagen, guárdala directamente.",
    )
  }
  const html = textOf(page)
  const shared: PageImage[] = []
  const shown: PageImage[] = []
  let base = page.url
  const add = (list: PageImage[], address: string, details: Omit<PageImage, "url"> = {}) => {
    if (address === "" || !URL.canParse(address, base)) return
    const { href, pathname } = new URL(address, base)
    if (isWebUrl(href) && !/\.svg$/i.test(pathname)) list.push({ url: href, ...details })
  }
  for (const [, name, inside = ""] of html.slice(0, html.lastIndexOf(">") + 1).matchAll(TAG)) {
    const tag = attributesOf(inside)
    if (name?.toLowerCase() === "base") {
      const href = tag.get("href") ?? ""
      if (URL.canParse(href, page.url)) base = new URL(href, page.url).href
      continue
    }
    if (name?.toLowerCase() === "meta") {
      if (SHARED.test(tag.get("property") ?? tag.get("name") ?? "")) {
        add(shared, tag.get("content") ?? "")
      }
      continue
    }
    const width = sideOf(tag.get("width"))
    const height = sideOf(tag.get("height"))
    if (Math.min(width ?? MIN_SIDE, height ?? MIN_SIDE) < MIN_SIDE) continue
    const best = largest(tag.get("data-srcset") ?? tag.get("srcset"))
    const alt = tag.get("alt") ?? ""
    const size =
      best.url === ""
        ? { ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) }
        : best.width === undefined
          ? {}
          : { width: best.width }
    add(
      shown,
      best.url || tag.get("data-src") || tag.get("data-lazy-src") || tag.get("src") || "",
      { ...(alt === "" ? {} : { alt: mediaName(alt) }), ...size },
    )
  }
  const images = new Map<string, PageImage>()
  for (const image of [...shared, ...shown]) {
    images.set(image.url, { ...images.get(image.url), ...image })
  }
  return [...images.values()]
}
