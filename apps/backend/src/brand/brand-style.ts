import {
  type BrandFont,
  type BrandItem,
  type BrandKind,
  type BrandSheet,
  type BrandValue,
  isSubstituteFont,
} from "@aivora/contracts"
import { colorDistance, isNeutral } from "./color.ts"

const SUMMARY_LENGTH = 5_000
const NEAR_COLOR = 0.04
const MAX_NOTICES = 6
const MIN_REFERENCES = 3
const USUAL_PART = 0.8
const BIG_TEXT = 56
const BIG_PART = 0.5
const SUMMARY_KINDS: readonly BrandKind[] = [
  "essence",
  "color",
  "font",
  "logo",
  "tone",
  "audience",
  "avoid",
  "layout",
  "photography",
  "variation",
  "phrase",
  "word",
  "emoji",
  "hashtag",
  "cta",
]

export interface UsedStyle {
  readonly colors: readonly { readonly hex: string; readonly where: string }[]
  readonly families: readonly { readonly name: string; readonly size: number }[]
}

function brief(value: BrandValue, fonts: readonly BrandFont[]): unknown {
  switch (value.kind) {
    case "color":
      return `${value.hex} ${value.text}`
    case "font":
      return {
        role: value.role,
        family: value.family,
        ...(value.text === "" ? {} : { use: value.text }),
        ...(isSubstituteFont(value, fonts) ? { substituteFor: value.seen || "unknown" } : {}),
      }
    case "logo":
      return { imageId: value.imageId, use: value.text }
    case "layout":
      return `${value.topic}: ${value.text}`
    default:
      return value.text
  }
}

export function brandSummary({ items, fonts }: BrandSheet): Record<string, unknown> | undefined {
  if (items.length === 0) return undefined
  const summary: Record<string, unknown> = {}
  let left = SUMMARY_LENGTH
  let cut = false
  for (const kind of SUMMARY_KINDS) {
    const kept: unknown[] = []
    for (const { value } of items) {
      if (value.kind !== kind) continue
      const entry = brief(value, fonts)
      const size = JSON.stringify(entry).length + 4
      if (size > left) {
        cut = true
        continue
      }
      left -= size
      kept.push(entry)
    }
    if (kept.length > 0) summary[kind] = kept
  }
  const references = items.filter(({ value }) => value.kind === "reference").length
  return { ...summary, references, ...(cut ? { more: "read_brand has the rest" } : {}) }
}

export function brandPalette(items: readonly BrandItem[]): readonly string[] {
  return items.flatMap(({ value }) => (value.kind === "color" ? [value.hex] : []))
}

function missingColors(used: UsedStyle["colors"], items: readonly BrandItem[]): string[] {
  const references = new Set(
    items.flatMap(({ value }) =>
      value.kind === "reference" && value.source === "own" ? [value.imageId] : [],
    ),
  )
  if (references.size < MIN_REFERENCES) return []
  return items.flatMap(({ value, evidence }) => {
    if (value.kind !== "color") return []
    const seen = evidence.images.filter((id) => references.has(id)).length
    return seen >= references.size * USUAL_PART &&
      !used.some(({ hex }) => colorDistance(hex, value.hex) <= NEAR_COLOR)
      ? [
          `Falta ${value.hex} (${value.text}): está en ${seen} de ${references.size} publicaciones del cliente.`,
        ]
      : []
  })
}

function bigInWrongLetter(
  families: UsedStyle["families"],
  values: readonly BrandValue[],
): string[] {
  const fonts = values.flatMap((value) => (value.kind === "font" ? [value] : []))
  const headline = fonts.find(({ role }) => role === "headline")?.family
  if (headline === undefined) return []
  const only = (name: string) =>
    fonts.filter(({ family }) => family.toLowerCase() === name.toLowerCase())
  const biggest = families.find(({ name }) => name.toLowerCase() === headline.toLowerCase())
  return families.flatMap(({ name, size }) => {
    const roles = only(name)
    return roles.length > 0 &&
      roles.every(({ role }) => role === "body") &&
      size >= BIG_TEXT &&
      size > (biggest?.size ?? 0) * BIG_PART
      ? [
          `Hay un texto de ${size} px en ${name}. Los textos grandes de este cliente, también precios y cifras, van en ${headline}.`,
        ]
      : []
  })
}

export function brandNotices(
  { colors, families }: UsedStyle,
  items: readonly BrandItem[],
): readonly string[] {
  const values = items.map(({ value }) => value)
  const palette = brandPalette(items)
  const letters = values.flatMap((value) =>
    value.kind === "font" ? [value.family.toLowerCase()] : [],
  )
  const notices = missingColors(colors, items)
  if (palette.length > 0) {
    for (const { hex, where } of colors) {
      if (isNeutral(hex)) continue
      const [nearest] = palette
        .map((brand) => ({ brand, distance: colorDistance(brand, hex) }))
        .sort((one, other) => one.distance - other.distance)
      if (nearest === undefined || nearest.distance <= NEAR_COLOR) continue
      notices.push(`${hex} (${where}) no está en la ficha. El más cercano es ${nearest.brand}.`)
    }
  }
  if (letters.length > 0) {
    for (const { name } of families) {
      if (!letters.includes(name.toLowerCase())) {
        notices.push(`La letra «${name}» no está en la ficha.`)
      }
    }
  }
  notices.push(...bigInWrongLetter(families, values))
  return notices.slice(0, MAX_NOTICES)
}
