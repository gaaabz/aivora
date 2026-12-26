import { readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { IMAGE_SIZES, type ImageSize } from "@aivora/contracts"
import { AgentToolError, type Fields, isFields } from "../agent-tools/agent-tool.ts"
import type { UsedStyle } from "../brand/brand-style.ts"
import type { FontFormat } from "../brand/font-file.ts"
import { unlessAborted } from "../images/image-studio.ts"
import { imagePath } from "../videos/composition.ts"
import {
  type DesignFont,
  type DesignTools,
  VIDEO_SUITE,
  type VideoSuite,
} from "../videos/video-suite.ts"
import { type ChromePage, withChromePage } from "./chrome.ts"
import {
  contrastScript,
  HIDE_TEXT,
  MAX_FINDINGS,
  measureScript,
  STYLE_SCRIPT,
} from "./design-check.ts"

export const DESIGN_TIMEOUT_MS = 60_000
const ORIGIN = "http://design.aivora.invalid"
const POLICY =
  "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const PREVIEW_QUALITY = 80

export const DESIGN_FONTS: readonly DesignFont[] = VIDEO_SUITE.browser.fonts
export const DESIGN_FAMILIES: readonly string[] = [
  ...new Set(DESIGN_FONTS.map(({ family }) => family)),
]

export interface ClientFont {
  readonly id: string
  readonly family: string
  readonly weight: string
  readonly style: string
  readonly file: string
  readonly format: FontFormat
}

export interface PageFont {
  readonly family: string
  readonly path: string
  readonly file: string
  readonly type: string
  readonly css: string
}

const FONT_TYPES: Readonly<Record<FontFormat, string>> = {
  ttf: "font/ttf",
  otf: "font/otf",
  woff2: "font/woff2",
}

function fontFace(font: Pick<ClientFont, "family" | "weight" | "style">, url: string): string {
  const { family, weight, style } = font
  return `@font-face{font-family:"${family}";src:url("${url}");font-style:${style};font-weight:${weight};font-display:block}`
}

function ownFaces(font: ClientFont, own: readonly ClientFont[], path: string): string {
  const relatives = own.filter(({ family }) => family === font.family)
  const weight = relatives.length === 1 && !font.weight.includes(" ") ? "1 1000" : font.weight
  const styles = relatives.some(({ style }) => style !== font.style)
    ? [font.style]
    : ["normal", "italic"]
  return styles.map((style) => fontFace({ ...font, weight, style }, path)).join("")
}

export function pageFonts(own: readonly ClientFont[], bundled?: string): readonly PageFont[] {
  const taken = new Set(own.map(({ family }) => family.toLowerCase()))
  const included = DESIGN_FONTS.filter(({ family }) => !taken.has(family.toLowerCase()))
  return [
    ...own.map((font) => {
      const { id, family, file, format } = font
      const path = `brand/${id}.${format}`
      return { family, path, file, type: FONT_TYPES[format], css: ownFaces(font, own, path) }
    }),
    ...(bundled === undefined ? [] : included).map((font) => {
      const path = `fonts/${font.file}`
      const file = join(bundled ?? "", basename(font.file))
      return { family: font.family, path, file, type: FONT_TYPES.ttf, css: fontFace(font, path) }
    }),
  ]
}

export function bundledFont(
  suite: Pick<VideoSuite, "designTools">,
  name: string,
): Buffer | undefined {
  const font = DESIGN_FONTS.find(({ file }) => basename(file) === name)
  if (font === undefined) return undefined
  try {
    return readFileSync(join(suite.designTools().fonts, basename(font.file)))
  } catch {
    return undefined
  }
}

export interface DesignRender {
  readonly job: string
  readonly document: string
  readonly images: ReadonlyMap<string, string>
  readonly fonts: readonly PageFont[]
  readonly palette?: readonly string[]
  readonly size: ImageSize
  readonly faithful?: boolean
  readonly tools: DesignTools
}

export interface RenderedDesign {
  readonly png: Buffer
  readonly preview: Buffer
  readonly used?: UsedStyle
}

export type RenderDesign = (request: DesignRender, signal: AbortSignal) => Promise<RenderedDesign>

interface Resource {
  readonly type: string
  readonly read: () => Buffer
}

function resourcesOf({ document, images, fonts }: DesignRender): ReadonlyMap<string, Resource> {
  return new Map<string, Resource>([
    [`${ORIGIN}/`, { type: "text/html; charset=utf-8", read: () => Buffer.from(document) }],
    ...fonts.map(({ path, file, type }): [string, Resource] => [
      `${ORIGIN}/${path}`,
      { type, read: () => readFileSync(file) },
    ]),
    ...[...images].map(([id, file]): [string, Resource] => [
      `${ORIGIN}/${imagePath(id)}`,
      { type: "image/png", read: () => readFileSync(file) },
    ]),
  ])
}

async function answer(
  page: ChromePage,
  resources: ReadonlyMap<string, Resource>,
  { requestId, request }: Fields,
): Promise<void> {
  const url = isFields(request) ? String(request.url) : ""
  const resource = resources.get(url)
  if (resource === undefined) {
    await page.call("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
    return
  }
  await page.call("Fetch.fulfillRequest", {
    requestId,
    responseCode: 200,
    responseHeaders: [
      { name: "content-type", value: resource.type },
      { name: "content-security-policy", value: POLICY },
    ],
    body: resource.read().toString("base64"),
  })
}

async function evaluate(page: ChromePage, expression: string): Promise<unknown> {
  const { result, exceptionDetails } = await page.call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (exceptionDetails !== undefined) throw new Error("the page could not be measured")
  return isFields(result) ? result.value : undefined
}

async function findingsOf(page: ChromePage, expression: string): Promise<readonly string[]> {
  const found = await evaluate(page, expression)
  if (!Array.isArray(found)) throw new Error("the page could not be measured")
  return found.map(String)
}

async function usedStyle(page: ChromePage): Promise<UsedStyle> {
  const used = await evaluate(page, STYLE_SCRIPT)
  if (!isFields(used) || !Array.isArray(used.colors) || !Array.isArray(used.families)) {
    throw new Error("the page could not be measured")
  }
  return {
    colors: used.colors
      .filter(isFields)
      .map(({ hex, where }) => ({ hex: String(hex), where: String(where) })),
    families: used.families
      .filter(isFields)
      .map(({ name, size }) => ({ name: String(name), size: Number(size) })),
  }
}

async function capture(page: ChromePage, options: Fields): Promise<string> {
  const { data } = await page.call("Page.captureScreenshot", options)
  return String(data)
}

export function createDesignRenderer(timeoutMs: number = DESIGN_TIMEOUT_MS): RenderDesign {
  return async (request, cancelled) => {
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(timeoutMs)])
    const { width, height } = IMAGE_SIZES[request.size]
    const resources = resourcesOf(request)
    const families = request.fonts.map(({ family }) => family)
    try {
      return await withChromePage(
        { executable: request.tools.browser, job: request.job },
        signal,
        async (page) => {
          const loaded = new Promise<void>((resolve, reject) => {
            page.on("Page.loadEventFired", () => resolve())
            page.on("Fetch.requestPaused", (params) => {
              answer(page, resources, params).catch(reject)
            })
          })
          loaded.catch(() => undefined)
          await page.call("Page.enable")
          await page.call("Emulation.setDeviceMetricsOverride", {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          })
          await page.call("Fetch.enable", { patterns: [{ urlPattern: "*" }] })
          await page.call("Page.navigate", { url: `${ORIGIN}/` })
          await unlessAborted(loaded, signal)
          const measured = await findingsOf(page, measureScript(families, request.faithful))
          const used = await usedStyle(page)
          const png = await capture(page, { format: "png" })
          const preview = await capture(page, { format: "jpeg", quality: PREVIEW_QUALITY })
          await evaluate(page, HIDE_TEXT)
          const bare = await capture(page, { format: "png" })
          const findings = [
            ...measured,
            ...(await findingsOf(
              page,
              contrastScript(png, bare, request.palette, request.faithful),
            )),
          ]
          if (findings.length > 0) {
            const more = findings.length - MAX_FINDINGS
            throw new AgentToolError(
              "check_failed",
              `El diseño no pasó la comprobación y no se guardó. Corrige esto y vuelve a intentarlo: ${findings.slice(0, MAX_FINDINGS).join(" | ")}${more > 0 ? ` | Y ${more} más.` : ""}`,
            )
          }
          return {
            png: Buffer.from(png, "base64"),
            preview: Buffer.from(preview, "base64"),
            used,
          }
        },
      )
    } catch (error) {
      cancelled.throwIfAborted()
      if (signal.aborted) {
        throw new AgentToolError(
          "timed_out",
          "El diseño tardó demasiado. Prueba con menos elementos o efectos.",
        )
      }
      if (error instanceof AgentToolError) throw error
      throw new AgentToolError(
        "render_failed",
        `No se pudo crear la imagen. Motivo: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}
