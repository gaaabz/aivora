import { IMAGE_SIZES, type ImageSize, isMediaId, VIDEO_SIZE } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import type { PageFont } from "../designs/design-renderer.ts"

export const VIDEO_LIMITS = {
  minSeconds: 2,
  maxSeconds: 30,
  source: 60_000,
  images: 20,
  clips: 12,
  clipSeconds: 0.3,
} as const

export const ENGINE_FAMILIES: readonly string[] = [
  "Inter",
  "Montserrat",
  "Poppins",
  "Outfit",
  "Oswald",
  "Roboto",
  "Lato",
  "Playfair Display",
]

const VOID_TAGS = new Set(["br", "img"])
const SHAPE_TAGS = new Set(["path", "circle", "rect", "line", "ellipse", "polygon", "polyline"])
const TAGS = new Set([
  ...VOID_TAGS,
  ...SHAPE_TAGS,
  "div",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "sup",
  "sub",
  "small",
  "section",
  "article",
  "main",
  "blockquote",
  "header",
  "footer",
  "ul",
  "ol",
  "li",
  "svg",
  "g",
])
const ATTRIBUTES = new Set([
  "class",
  "id",
  "style",
  "alt",
  "viewBox",
  "d",
  "points",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "width",
  "height",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "fill-rule",
  "transform",
  "pathLength",
  "data-layout-allow-overflow",
  "data-layout-allow-overlap",
  "data-layout-allow-occlusion",
  "data-layout-bleed",
  "data-layout-ignore",
])

const CLIP_ATTRIBUTES = ["src", "data-start", "data-duration", "data-media-start", "data-has-audio"]
const SECONDS = /^\d{1,3}(?:\.\d{1,3})?$/

const TAG = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-zA-Z][a-zA-Z0-9-]*="[^"<>]*")*)\s*(\/?)>/y
const ATTRIBUTE = /([a-zA-Z][a-zA-Z0-9-]*)="([^"]*)"/g
const RESOURCE = /[\\<]|\b(?:url|src|image|image-set|cross-fade|element|paint|attr)\s*\(/i
const AT_RULE = /@(?!(?:-webkit-)?keyframes\b)[a-z-]*/i
const ENDLESS = /\binfinite\b/i

const COMMENT = /\/\*[\s\S]*?\*\//g
const STYLE_ATTRIBUTE = /\sstyle="([^"]*)"/g
const PROPERTY = /(--[\w-]+)\s*:\s*([^;{}]+)/g
const VARIABLE = /var\(\s*(--[\w-]+)[^()]*\)/g
const FONT = /(?<![\w-])font(-family)?\s*:\s*([^;{}]+)/gi
const BEFORE_FAMILY = /^[^"']*[\d)][a-z%]*\s+/i
const NOT_A_NAME =
  /^(?:var\(.*|inherit|initial|unset|revert|revert-layer|(?:ui-)?(?:sans-serif|serif|monospace)|cursive|fantasy|system-ui)$/i

export const GSAP_FILE = "gsap.min.js"

const SCRIPT_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ")
const CLIP_POLICY = `${SCRIPT_POLICY}; media-src 'self'`
const LENGTH_DRIFT = 0.1

const STILL_STYLE = "#aivora-root *{animation:none!important;transition:none!important}"

export interface MarkupSource {
  readonly html: string
  readonly css: string
}

export interface VideoSource extends MarkupSource {
  readonly seconds: number
  readonly javascript?: string | undefined
}

export interface ImageSource extends MarkupSource {
  readonly size: ImageSize
}

export interface Composition {
  readonly document: string
  readonly images: readonly string[]
}

export interface PlacedClip {
  readonly videoId: string
  readonly file: string
  readonly at: number
  readonly start: number
  readonly seconds: number
  readonly sound: boolean
}

export interface VideoComposition extends Composition {
  readonly clips: readonly PlacedClip[]
  readonly fonts: readonly PageFont[]
}

function refuse(field: string, message: string): AgentToolError {
  return new AgentToolError("malformed_request", message, field)
}

function checkStyle(field: string, text: string): void {
  const resource = RESOURCE.exec(text)?.[0]
  if (resource !== undefined) {
    throw refuse(
      field,
      `El estilo no puede usar «${resource}». Para poner una imagen usa la etiqueta img con su identificador.`,
    )
  }
  const rule = AT_RULE.exec(text)?.[0]
  if (rule !== undefined) {
    throw refuse(field, `El estilo solo admite la regla @keyframes, no «${rule}».`)
  }
  if (ENDLESS.test(text)) {
    throw refuse(field, "Las animaciones deben tener un número de repeticiones, no infinite.")
  }
}

function placeClip(source: string, seconds: number, clips: PlacedClip[]): string {
  const given = new Map([...source.matchAll(ATTRIBUTE)].map(([, name, value]) => [name, value]))
  const time = (name: string, usual?: string) => {
    const value = given.get(name) ?? usual ?? ""
    if (!SECONDS.test(value)) {
      throw refuse("html", `Cada video necesita ${name} en segundos, por ejemplo ${name}="2.5".`)
    }
    return Number(value)
  }
  const videoId = given.get("src")
  if (!isMediaId(videoId)) {
    throw refuse("html", "El src de cada video debe ser el identificador de un vídeo guardado.")
  }
  const clip = {
    videoId,
    file: `assets/clip-${clips.length + 1}.mp4`,
    at: time("data-start"),
    start: time("data-media-start", "0"),
    seconds: time("data-duration"),
    sound: given.get("data-has-audio") === "true",
  }
  const { clips: most, clipSeconds } = VIDEO_LIMITS
  if (clip.seconds < clipSeconds || clip.at + clip.seconds > seconds + 0.001) {
    throw refuse(
      "html",
      `El video que empieza en ${clip.at} s debe durar al menos ${clipSeconds} s y terminar antes del segundo ${seconds}.`,
    )
  }
  clips.push(clip)
  if (clips.length > most) throw refuse("html", `El diseño admite ${most} videos como máximo.`)
  const id = given.has("id") ? "" : ` id="aivora-clip-${clips.length}"`
  return `${id} src="${clip.file}" data-start="${clip.at}" data-duration="${clip.seconds}" data-track-index="${clips.length}" muted playsinline`
}

function rewriteAttributes(tag: string, source: string, images: Set<string>): string {
  return source.replace(ATTRIBUTE, (written, name: string, value: string) => {
    if (tag === "video" && CLIP_ATTRIBUTES.includes(name)) return ""
    if (tag === "img" && name === "src") {
      if (!isMediaId(value)) {
        throw refuse("html", "El src de cada img debe ser el identificador de una imagen guardada.")
      }
      images.add(value)
      return `src="${imagePath(value)}"`
    }
    if (!ATTRIBUTES.has(name)) throw refuse("html", `El atributo ${name} no se admite.`)
    if (name === "alt") return written
    if (value.includes("&")) throw refuse("html", `El atributo ${name} no puede llevar «&».`)
    checkStyle("html", value)
    return written
  })
}

function rewriteHtml(
  html: string,
  images: Set<string>,
  placed: ((attributes: string) => string) | undefined,
): string {
  const open: string[] = []
  let out = ""
  let at = 0
  for (;;) {
    const next = html.indexOf("<", at)
    if (next === -1) break
    TAG.lastIndex = next
    const match = TAG.exec(html)
    if (match === null) {
      throw refuse("html", `Esta parte no es válida: «${html.slice(next, next + 60)}».`)
    }
    const [whole, closing, tag = "", attributes = "", selfClosing] = match
    const clip = tag === "video" && placed !== undefined
    if (!TAGS.has(tag) && !clip) throw refuse("html", `La etiqueta ${tag} no se admite.`)
    if (open.at(-1) === "video" && (closing !== "/" || html.slice(at, next).trim() !== "")) {
      throw refuse("html", "La etiqueta video va vacía: ciérrala justo después de abrirla.")
    }
    out += html.slice(at, next)
    if (closing === "/") {
      if (attributes !== "" || open.pop() !== tag) {
        throw refuse("html", `La etiqueta de cierre ${tag} no corresponde a la que está abierta.`)
      }
      out += `</${tag}>`
    } else {
      const alone = VOID_TAGS.has(tag) || (SHAPE_TAGS.has(tag) && selfClosing === "/")
      if (selfClosing === "/" && !alone) {
        throw refuse("html", `La etiqueta ${tag} necesita su etiqueta de cierre.`)
      }
      if (!alone) open.push(tag)
      const written = rewriteAttributes(tag, attributes, images)
      out += `<${tag}${clip && closing !== "/" ? placed(attributes) : ""}${written}${alone ? "/" : ""}>`
    }
    at = next + whole.length
  }
  if (open.length > 0) throw refuse("html", `Falta cerrar la etiqueta ${open.at(-1)}.`)
  return out + html.slice(at)
}

export function imagePath(id: string): string {
  return `assets/${id}.png`
}

function rootStyle({ width, height }: { readonly width: number; readonly height: number }): string {
  return `html,body{margin:0;background:#000}#aivora-root{position:relative;width:${width}px;height:${height}px;overflow:hidden}#aivora-root *{box-sizing:border-box}`
}

function readMarkup(
  { html, css }: MarkupSource,
  placed?: (attributes: string) => string,
): {
  readonly body: string
  readonly images: readonly string[]
} {
  const { source, images: maxImages } = VIDEO_LIMITS
  for (const [field, text] of Object.entries({ html, css })) {
    if (text.trim() === "" || text.length > source) {
      throw refuse(field, `Debe tener entre 1 y ${source} caracteres.`)
    }
  }
  checkStyle("css", css)
  const images = new Set<string>()
  const body = rewriteHtml(html, images, placed)
  if (images.size > maxImages) {
    throw refuse("html", `El diseño admite ${maxImages} imágenes como máximo.`)
  }
  return { body, images: [...images] }
}

function timelineCheck(seconds: number): string {
  return `(() => {
const timeline = window.__timelines?.main
const fail = (message) => { throw new Error(message) }
if (typeof timeline?.totalDuration !== "function") fail('Falta registrar la línea de tiempo: window.__timelines["main"] = tl')
if (!timeline.paused()) fail("La línea de tiempo debe crearse en pausa: gsap.timeline({ paused: true })")
const length = timeline.totalDuration()
if (length > 1000000) fail("La línea de tiempo no termina nunca. Usa un número de repeticiones finito")
if (Math.abs(length - ${seconds}) > ${LENGTH_DRIFT}) fail("La línea de tiempo dura " + Math.round(length * 100) / 100 + " s y el vídeo ${seconds} s. Deben durar lo mismo: ajusta los tiempos o termina con tl.set({}, {}, ${seconds})")
if (gsap.globalTimeline.getChildren(false).filter((child) => child.totalDuration() > 0).length > 1) fail("Hay animaciones fuera de la línea de tiempo. Añádelas todas a tl")
})()`
}

function scriptsOf(javascript: string, seconds: number): string {
  const code = javascript.replace(/<(?=\/script|!--)/gi, "\\x3C")
  return [
    `<script src="${GSAP_FILE}"></script>`,
    `<script>window.__timelines = window.__timelines || {}</script>`,
    `<script>\n${code}\n</script>`,
    `<script>${timelineCheck(seconds)}</script>\n`,
  ].join("\n")
}

function documentOf(
  styles: readonly string[],
  root: string,
  body: string,
  { policy = "", scripts = "" }: { readonly policy?: string; readonly scripts?: string } = {},
): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
${policy}<title>Aivora</title>
${styles.map((style) => `<style>${style}</style>`).join("\n")}
</head>
<body>
<div id="aivora-root"${root}>
${body}
</div>
${scripts}</body>
</html>
`
}

function familiesOf({ html, css }: MarkupSource): readonly string[] {
  const styles = [css, ...[...html.matchAll(STYLE_ATTRIBUTE)].map(([, style = ""]) => style)]
    .join(";")
    .replace(COMMENT, "")
  const properties = new Map(
    [...styles.matchAll(PROPERTY)].map(([, name = "", value = ""]) => [name, value.trim()]),
  )
  return [...styles.matchAll(FONT)].flatMap(([, long, written = ""]) => {
    const value = written.replace(VARIABLE, (whole, name: string) => properties.get(name) ?? whole)
    const [first = ""] = (long === undefined ? value.replace(BEFORE_FAMILY, "") : value).split(",")
    const family = first
      .replace(/!\s*important/i, "")
      .replace(/["']/g, "")
      .trim()
    return family === "" || NOT_A_NAME.test(family) ? [] : [family]
  })
}

function usedFonts(source: MarkupSource, fonts: readonly PageFont[]): readonly PageFont[] {
  const known = [...new Set([...fonts.map(({ family }) => family), ...ENGINE_FAMILIES])]
  const names = new Set(known.map((family) => family.toLowerCase()))
  const used = familiesOf(source)
  const unknown = used.find((family) => !names.has(family.toLowerCase()))
  if (unknown !== undefined) {
    throw refuse(
      "css",
      `La letra «${unknown}» no está disponible para este cliente. Puedes usar: ${known.join(", ")}.`,
    )
  }
  const text = `${source.css}${source.html}`.toLowerCase()
  return fonts.filter(({ family }) => text.includes(family.toLowerCase()))
}

export function composeVideo(
  { html, css, seconds, javascript }: VideoSource,
  available: readonly PageFont[] = [],
): VideoComposition {
  const { minSeconds, maxSeconds } = VIDEO_LIMITS
  if (!Number.isFinite(seconds) || seconds < minSeconds || seconds > maxSeconds) {
    throw refuse("seconds", `La duración debe estar entre ${minSeconds} y ${maxSeconds} segundos.`)
  }
  const { source } = VIDEO_LIMITS
  if (javascript !== undefined && (javascript.trim() === "" || javascript.length > source)) {
    throw refuse("javascript", `Debe tener entre 1 y ${source} caracteres.`)
  }
  const clips: PlacedClip[] = []
  const { body, images } = readMarkup({ html, css }, (attributes) =>
    placeClip(attributes, seconds, clips),
  )
  const policy =
    clips.length > 0 ? CLIP_POLICY : javascript === undefined ? undefined : SCRIPT_POLICY
  const fonts = usedFonts({ html, css }, available)
  const { width, height } = VIDEO_SIZE
  return {
    images,
    clips,
    fonts,
    document: documentOf(
      [...fonts.map((font) => font.css), rootStyle(VIDEO_SIZE), css],
      ` data-composition-id="main" data-start="0" data-duration="${seconds}" data-width="${width}" data-height="${height}"${javascript === undefined ? " data-no-timeline" : ""}`,
      body,
      {
        ...(policy === undefined
          ? {}
          : { policy: `<meta http-equiv="Content-Security-Policy" content="${policy}">\n` }),
        ...(javascript === undefined ? {} : { scripts: scriptsOf(javascript, seconds) }),
      },
    ),
  }
}

export function composeImage({ html, css, size }: ImageSource, fontFaces: string): Composition {
  if (/@/.test(css)) {
    throw refuse("css", "Una imagen no admite reglas con @, tampoco @keyframes.")
  }
  const { body, images } = readMarkup({ html, css })
  return {
    images,
    document: documentOf([fontFaces, rootStyle(IMAGE_SIZES[size]), css, STILL_STYLE], "", body),
  }
}
