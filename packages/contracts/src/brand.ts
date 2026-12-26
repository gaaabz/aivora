import { isClientId } from "./client.ts"
import { isMediaId, PIECE_NETWORKS, type PieceNetwork } from "./lote.ts"
import { postLink, socialNetwork } from "./social-post.ts"

export const READ_BRAND_TOOL = "read_brand"
export const PROPOSE_BRAND_TOOL = "propose_brand"
export const MEASURE_COLORS_TOOL = "measure_colors"
export const BRAND_PATH = "/brand"
export const BRAND_FONTS_PATH = "/brand/fonts"
export const BRAND_POSTS_PATH = "/brand/posts"

export const BRAND_KINDS = {
  essence: { max: 1, length: 1500 },
  color: { max: 12, length: 120 },
  font: { max: 6, length: 200 },
  logo: { max: 8, length: 200 },
  layout: { max: 14, length: 400 },
  photography: { max: 6, length: 400 },
  variation: { max: 8, length: 300 },
  audience: { max: 4, length: 300 },
  tone: { max: 10, length: 300 },
  phrase: { max: 12, length: 300 },
  word: { max: 30, length: 60 },
  emoji: { max: 20, length: 40 },
  hashtag: { max: 20, length: 80 },
  cta: { max: 10, length: 160 },
  avoid: { max: 15, length: 300 },
  reference: { max: 24, length: 3000 },
} as const

export type BrandKind = keyof typeof BRAND_KINDS

export const FONT_ROLES = ["headline", "body", "accent"] as const
export type FontRole = (typeof FONT_ROLES)[number]

export const LAYOUT_TOPICS = [
  "grid",
  "space",
  "hierarchy",
  "text",
  "logo",
  "shapes",
  "texture",
  "illustration",
  "other",
] as const
export type LayoutTopic = (typeof LAYOUT_TOPICS)[number]

export const REFERENCE_SOURCES = ["own", "inspiration"] as const
export type ReferenceSource = (typeof REFERENCE_SOURCES)[number]

export const BRAND_LIMITS = {
  fontBytes: 10 * 1024 * 1024,
  fonts: 16,
  familyLength: 80,
  noteLength: 200,
  evidenceImages: 24,
  doubts: 6,
  versions: 10,
  commandIds: 200,
} as const

export type BrandValue =
  | { readonly kind: "color"; readonly hex: string; readonly text: string }
  | {
      readonly kind: "font"
      readonly role: FontRole
      readonly family: string
      readonly seen: string
      readonly text: string
    }
  | { readonly kind: "logo"; readonly imageId: string; readonly text: string }
  | { readonly kind: "layout"; readonly topic: LayoutTopic; readonly text: string }
  | {
      readonly kind: "reference"
      readonly imageId: string
      readonly source: ReferenceSource
      readonly network: PieceNetwork
      readonly text: string
      readonly link?: string
    }
  | {
      readonly kind: Exclude<BrandKind, "color" | "font" | "logo" | "layout" | "reference">
      readonly text: string
    }

export type BrandReference = Extract<BrandValue, { kind: "reference" }>

export interface BrandPost {
  readonly clientId: string
  readonly value: Omit<BrandReference, "imageId">
  readonly image: string
}

export const POST_OUTCOMES = ["saved", "completed", "repeated"] as const
export type PostOutcome = (typeof POST_OUTCOMES)[number]

export interface BrandEvidence {
  readonly images: readonly string[]
  readonly person: boolean
  readonly note?: string
}

export interface BrandDraft {
  readonly value: BrandValue
  readonly evidence: BrandEvidence
}

export interface BrandItem extends BrandDraft {
  readonly id: string
}

export interface BrandProposal {
  readonly id: string
  readonly target?: string
  readonly draft?: BrandDraft
}

export interface BrandFont {
  readonly id: string
  readonly name: string
  readonly family: string
  readonly weight: string
  readonly style: "normal" | "italic"
  readonly own: boolean
}

export interface BrandVersion {
  readonly at: string
  readonly count: number
}

export interface BrandSheet {
  readonly clientId: string
  readonly revision: number
  readonly items: readonly BrandItem[]
  readonly proposals: readonly BrandProposal[]
  readonly doubts: readonly string[]
  readonly fonts: readonly BrandFont[]
  readonly versions: readonly BrandVersion[]
}

export type BrandAction =
  | { readonly kind: "accept"; readonly ids: readonly string[] }
  | { readonly kind: "reject"; readonly ids: readonly string[] }
  | { readonly kind: "save"; readonly id: string; readonly value: BrandValue }
  | { readonly kind: "remove"; readonly id: string }
  | { readonly kind: "restore"; readonly at: string }
  | { readonly kind: "remove_font"; readonly id: string }

export interface BrandCommand {
  readonly clientId: string
  readonly revision: number
  readonly action: BrandAction
}

export const BRAND_REFUSALS = [
  "malformed_request",
  "unknown_client",
  "unknown_item",
  "unknown_media",
  "stale_revision",
  "too_many",
  "too_large",
  "invalid_font",
  "brand_failed",
] as const

export type BrandRefusalCode = (typeof BRAND_REFUSALS)[number]

export type BrandParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string; readonly field?: string }

const HEX = /^#[0-9a-f]{6}$/i
const SINGLE: Partial<Record<BrandKind, { readonly pattern: RegExp; readonly error: string }>> = {
  word: { pattern: /^[^,;\n]+$/, error: "Escribe una sola palabra o expresión por dato." },
  emoji: {
    pattern: /^[^\p{L},;\n]+$/u,
    error: "Escribe solo el emoji. Cuándo se usa va en el tono.",
  },
  hashtag: { pattern: /^#[\p{L}\p{N}\p{M}_]+$/u, error: "Escribe un solo hashtag por dato." },
}
const FAMILY = /^[\p{L}\p{N}][\p{L}\p{N} ._+-]*$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function refuse(error: string, field?: string) {
  return { ok: false, error, ...(field === undefined ? {} : { field }) } as const
}

function cleanText(value: unknown): string | undefined {
  return typeof value === "string"
    ? value
        .replace(/\r\n?/g, "\n")
        .replace(/\p{C}/gu, (char) => (/\n|\u200d|[\u{e0020}-\u{e007f}]/u.test(char) ? char : ""))
        .trim()
    : undefined
}

export function isFontFamily(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= BRAND_LIMITS.familyLength && FAMILY.test(value)
  )
}

export function isBrandKind(value: unknown): value is BrandKind {
  return typeof value === "string" && Object.hasOwn(BRAND_KINDS, value)
}

export function parseBrandValue(input: unknown): BrandParseResult<BrandValue> {
  if (!isRecord(input) || !isBrandKind(input.kind)) {
    return refuse(`El tipo debe ser uno de estos: ${Object.keys(BRAND_KINDS).join(", ")}.`, "kind")
  }
  const { kind } = input
  const { length } = BRAND_KINDS[kind]
  const text = cleanText(input.text ?? "")
  if (text === undefined || text.length > length) {
    return refuse(`El texto debe tener ${length} caracteres o menos.`, "text")
  }
  if (text === "" && kind !== "font" && kind !== "reference") {
    return refuse("Falta el texto.", "text")
  }
  const single = SINGLE[kind]
  if (single !== undefined && !single.pattern.test(text)) return refuse(single.error, "text")
  switch (kind) {
    case "color": {
      const { hex } = input
      return typeof hex === "string" && HEX.test(hex)
        ? { ok: true, value: { kind, hex: hex.toUpperCase(), text } }
        : refuse("El color debe tener el formato #RRGGBB.", "hex")
    }
    case "font": {
      const role = FONT_ROLES.find((candidate) => candidate === input.role)
      const seen = cleanText(input.seen ?? "")
      if (role === undefined) {
        return refuse(`El uso de la letra debe ser ${FONT_ROLES.join(", ")}.`, "role")
      }
      if (!isFontFamily(input.family)) return refuse("La familia de letra no es válida.", "family")
      if (seen === undefined || seen.length > BRAND_LIMITS.familyLength) {
        return refuse(
          `La letra vista debe tener ${BRAND_LIMITS.familyLength} caracteres o menos.`,
          "seen",
        )
      }
      return { ok: true, value: { kind, role, family: input.family, seen, text } }
    }
    case "logo":
      return isMediaId(input.imageId)
        ? { ok: true, value: { kind, imageId: input.imageId, text } }
        : refuse("Falta la imagen del logo.", "imageId")
    case "layout": {
      const topic = LAYOUT_TOPICS.find((candidate) => candidate === input.topic)
      return topic === undefined
        ? refuse(`El tema debe ser uno de estos: ${LAYOUT_TOPICS.join(", ")}.`, "topic")
        : { ok: true, value: { kind, topic, text } }
    }
    case "reference": {
      const network = PIECE_NETWORKS.find((candidate) => candidate === input.network)
      const source = REFERENCE_SOURCES.find((candidate) => candidate === input.source)
      if (!isMediaId(input.imageId)) return refuse("Falta la imagen de la publicación.", "imageId")
      if (source === undefined) {
        return refuse("Indica si es del cliente (own) o solo inspiración (inspiration).", "source")
      }
      if (network === undefined) {
        return refuse(`La red debe ser una de estas: ${PIECE_NETWORKS.join(", ")}.`, "network")
      }
      const { imageId, link } = input
      if (link === undefined) return { ok: true, value: { kind, imageId, source, network, text } }
      return typeof link === "string" && postLink(link) === link && socialNetwork(link) === network
        ? { ok: true, value: { kind, imageId, source, network, text, link } }
        : refuse("El enlace de la publicación no es válido.", "link")
    }
    default:
      return { ok: true, value: { kind, text } }
  }
}

export function parseBrandEvidence(input: unknown): BrandParseResult<BrandEvidence> {
  if (!isRecord(input)) return refuse("Falta de dónde sale este dato.", "fromImages")
  const { images = [], person = false } = input
  const note = cleanText(input.note ?? "")
  if (
    !Array.isArray(images) ||
    images.length > BRAND_LIMITS.evidenceImages ||
    !images.every(isMediaId)
  ) {
    return refuse("Las referencias del dato no son válidas.", "fromImages")
  }
  if (typeof person !== "boolean") return refuse("El origen no es válido.", "fromPerson")
  if (images.length === 0 && !person) {
    return refuse("Indica de qué imágenes sale este dato, o que lo dijo la persona.", "fromImages")
  }
  if (note === undefined || note.length > BRAND_LIMITS.noteLength) {
    return refuse(`La nota debe tener ${BRAND_LIMITS.noteLength} caracteres o menos.`, "note")
  }
  return {
    ok: true,
    value: { images: [...new Set(images)], person, ...(note === "" ? {} : { note }) },
  }
}

export function parseBrandDraft(input: unknown): BrandParseResult<BrandDraft> {
  if (!isRecord(input)) return refuse("El dato de la marca no es válido.")
  const value = parseBrandValue(input.value)
  if (!value.ok) return value
  const evidence = parseBrandEvidence(input.evidence)
  return evidence.ok
    ? { ok: true, value: { value: value.value, evidence: evidence.value } }
    : evidence
}

function parseAll<T>(input: unknown, parse: (entry: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(input)) return undefined
  const all = input.map(parse)
  return all.every((entry) => entry !== undefined) ? (all as T[]) : undefined
}

export function parseBrandItems(input: unknown): readonly BrandItem[] | undefined {
  return parseAll(input, (entry) => {
    if (!isRecord(entry) || !isMediaId(entry.id)) return undefined
    const draft = parseBrandDraft(entry)
    return draft.ok ? { id: entry.id, ...draft.value } : undefined
  })
}

export function parseBrandProposals(input: unknown): readonly BrandProposal[] | undefined {
  return parseAll(input, (entry) => {
    if (!isRecord(entry) || !isMediaId(entry.id)) return undefined
    const { id, target } = entry
    if (target !== undefined && !isMediaId(target)) return undefined
    if (entry.draft === undefined) return target === undefined ? undefined : { id, target }
    const draft = parseBrandDraft(entry.draft)
    return draft.ok
      ? { id, draft: draft.value, ...(target === undefined ? {} : { target }) }
      : undefined
  })
}

export function parseDoubts(input: unknown): readonly string[] | undefined {
  const doubts = parseAll(input, cleanText)
  return doubts !== undefined &&
    doubts.length <= BRAND_LIMITS.doubts &&
    doubts.every((doubt) => doubt !== "" && doubt.length <= BRAND_LIMITS.noteLength)
    ? doubts
    : undefined
}

export function parseBrandFonts(input: unknown): readonly BrandFont[] | undefined {
  return parseAll(input, (entry) => {
    if (!isRecord(entry)) return undefined
    const { id, name, family, weight, style, own } = entry
    if (typeof id !== "string" || typeof name !== "string" || !isFontFamily(family))
      return undefined
    if (typeof weight !== "string" || !/^\d{1,4}( \d{1,4})?$/.test(weight)) return undefined
    if ((style !== "normal" && style !== "italic") || typeof own !== "boolean") return undefined
    return { id, name, family, weight, style, own }
  })
}

export function parseBrandSheet(input: unknown): BrandSheet | undefined {
  if (!isRecord(input) || !isClientId(input.clientId)) return undefined
  const { clientId, revision } = input
  const items = parseBrandItems(input.items)
  const proposals = parseBrandProposals(input.proposals)
  const doubts = parseDoubts(input.doubts)
  const fonts = parseBrandFonts(input.fonts)
  const versions = parseAll(input.versions, (entry) =>
    isRecord(entry) && typeof entry.at === "string" && typeof entry.count === "number"
      ? { at: entry.at, count: entry.count }
      : undefined,
  )
  if (typeof revision !== "number" || items === undefined || proposals === undefined) {
    return undefined
  }
  if (doubts === undefined || fonts === undefined || versions === undefined) return undefined
  return { clientId, revision, items, proposals, doubts, fonts, versions }
}

function parseBrandAction(input: unknown): BrandParseResult<BrandAction> {
  const malformed = refuse("La orden sobre la marca no es válida.")
  if (!isRecord(input)) return malformed
  const { kind, id, ids, at } = input
  switch (kind) {
    case "accept":
    case "reject":
      return Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= BRAND_LIMITS.commandIds &&
        ids.every(isMediaId)
        ? { ok: true, value: { kind, ids } }
        : malformed
    case "save": {
      const value = parseBrandValue(input.value)
      if (!value.ok) return value
      return isMediaId(id) ? { ok: true, value: { kind, id, value: value.value } } : malformed
    }
    case "remove":
    case "remove_font":
      return isMediaId(id) ? { ok: true, value: { kind, id } } : malformed
    case "restore":
      return typeof at === "string" ? { ok: true, value: { kind, at } } : malformed
    default:
      return malformed
  }
}

export function parseBrandCommand(input: unknown): BrandParseResult<BrandCommand> {
  if (!isRecord(input) || !isClientId(input.clientId) || typeof input.revision !== "number") {
    return refuse("La orden sobre la marca no es válida.")
  }
  const action = parseBrandAction(input.action)
  return action.ok
    ? {
        ok: true,
        value: { clientId: input.clientId, revision: input.revision, action: action.value },
      }
    : action
}

export function parseBrandPost(input: unknown): BrandParseResult<BrandPost> {
  if (!isRecord(input) || !isClientId(input.clientId) || typeof input.image !== "string") {
    return refuse("La publicación no es válida.")
  }
  const { clientId, image, source, network, text, link } = input
  const parsed = parseBrandValue({
    kind: "reference",
    imageId: "new",
    source,
    network,
    text,
    link,
  })
  if (!parsed.ok) return parsed
  if (parsed.value.kind !== "reference") return refuse("La publicación no es válida.")
  const { imageId: _new, ...value } = parsed.value
  return { ok: true, value: { clientId, value, image } }
}

export function isSubstituteFont(
  { family, seen }: Extract<BrandValue, { kind: "font" }>,
  fonts: readonly BrandFont[],
): boolean {
  if (fonts.some((font) => font.own && font.family === family)) return false
  return seen.toLowerCase() !== family.toLowerCase()
}
