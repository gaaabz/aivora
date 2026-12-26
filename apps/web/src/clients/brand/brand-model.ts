import {
  type BrandEvidence,
  type BrandFont,
  type BrandKind,
  type BrandSheet,
  type BrandValue,
  type FontRole,
  isSubstituteFont,
  type LayoutTopic,
} from "@aivora/contracts"

export interface BrandSection {
  readonly title: string
  readonly kinds: readonly BrandKind[]
}

export const BRAND_SECTIONS: readonly BrandSection[] = [
  { title: "Esencia", kinds: ["essence"] },
  { title: "Colores", kinds: ["color"] },
  { title: "Letras", kinds: ["font"] },
  { title: "Logos", kinds: ["logo"] },
  { title: "Siempre igual", kinds: ["layout", "photography"] },
  { title: "Lo que varía", kinds: ["variation"] },
  { title: "Nunca", kinds: ["avoid"] },
  { title: "Cómo habla", kinds: ["audience", "tone", "phrase", "cta"] },
  { title: "Palabras, emojis y hashtags", kinds: ["word", "emoji", "hashtag"] },
  { title: "Publicaciones de referencia", kinds: ["reference"] },
]

export const ROLE_NAMES: Readonly<Record<FontRole, string>> = {
  headline: "Titulares",
  body: "Textos",
  accent: "Detalles",
}

const TOPIC_NAMES: Readonly<Record<LayoutTopic, string>> = {
  grid: "Estructura",
  space: "Espacio",
  hierarchy: "Jerarquía",
  text: "Texto",
  logo: "Logo",
  shapes: "Formas",
  texture: "Textura",
  illustration: "Ilustración",
  other: "Detalle",
}

const KIND_NAMES: Partial<Record<BrandKind, string>> = {
  photography: "Fotos",
  audience: "Público",
  tone: "Tono",
  phrase: "Frase real",
  cta: "Invitación",
}

export function labelOf(value: BrandValue): string | undefined {
  return value.kind === "layout" ? TOPIC_NAMES[value.topic] : KIND_NAMES[value.kind]
}

export function summaryOf(value: BrandValue): string {
  switch (value.kind) {
    case "color":
      return `${value.hex} · ${value.text}`
    case "font":
      return [value.family, value.text].filter((part) => part !== "").join(" · ")
    case "reference":
      return value.text === "" ? "Sin texto" : value.text
    default:
      return value.text
  }
}

export function changedPart(before: BrandValue, after: BrandValue): string {
  return before.kind === "color" && before.text === after.text ? before.hex : summaryOf(before)
}

export interface BrandEntry {
  readonly id: string
  readonly value: BrandValue
  readonly evidence: BrandEvidence
  readonly proposalId?: string
  readonly before?: BrandValue
  readonly removal?: boolean
}

export interface BrandContent {
  readonly confirmed: readonly BrandEntry[]
  readonly proposed: readonly BrandEntry[]
}

export function contentOf({ items, proposals }: BrandSheet): BrandContent {
  return {
    confirmed: items,
    proposed: proposals.flatMap(({ id, target, draft }): BrandEntry[] => {
      const item = items.find((candidate) => candidate.id === target)
      if (draft === undefined) {
        return item === undefined ? [] : [{ ...item, proposalId: id, removal: true }]
      }
      return [
        {
          id,
          proposalId: id,
          ...draft,
          ...(item === undefined ? {} : { before: item.value }),
        },
      ]
    }),
  }
}

export function ownReferences({ items, proposals }: BrandSheet): ReadonlySet<string> {
  const values = [...items, ...proposals.flatMap(({ draft }) => draft ?? [])]
  return new Set(
    values.flatMap(({ value }) =>
      value.kind === "reference" && value.source === "own" ? [value.imageId] : [],
    ),
  )
}

export function sourceText(evidence: BrandEvidence, own: ReadonlySet<string>): string {
  const seen = evidence.images.filter((id) => own.has(id)).length
  if (seen > 0) return `En ${seen} de ${own.size} publicaciones`
  return evidence.person ? "Lo dijiste tú" : "De una imagen tuya"
}

export function fontOf(
  { family }: { readonly family: string },
  fonts: readonly BrandFont[],
): BrandFont | undefined {
  return fonts.find((font) => font.family === family)
}

export function substituteText(
  value: Extract<BrandValue, { kind: "font" }>,
  fonts: readonly BrandFont[],
): string | undefined {
  if (!isSubstituteFont(value, fonts)) return undefined
  return value.seen === ""
    ? "Es la más parecida que tiene Aivora. Sube el archivo de la letra real."
    : `Es la más parecida que tiene Aivora a «${value.seen}». Sube su archivo para usar la real.`
}

const COUNTED: readonly (readonly [BrandKind, string, string])[] = [
  ["color", "color", "colores"],
  ["font", "letra", "letras"],
  ["logo", "logo", "logos"],
  ["layout", "regla de composición", "reglas de composición"],
  ["phrase", "frase", "frases"],
  ["reference", "referencia", "referencias"],
]

export function proposalSummary(entries: readonly BrandEntry[], changes: boolean): string {
  if (changes) return entries.length === 1 ? "1 cambio" : `${entries.length} cambios`
  const parts = COUNTED.flatMap(([kind, one, many]) => {
    const count = entries.filter(({ value }) => value.kind === kind).length
    return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]
  })
  return parts.length > 0 ? parts.join(" · ") : `${entries.length} datos`
}

const WHEN = new Intl.DateTimeFormat("es", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
})

export function whenText(at: string): string {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? "" : WHEN.format(date)
}

export function learnDraft(name: string, files: boolean): string {
  return files
    ? `Te paso publicaciones de ${name}. Míralas y apréndete su marca para que las próximas salgan igual.`
    : `Quiero que aprendas la marca de ${name}. Te cuento: `
}

export function updateDraft(name: string): string {
  return `Guardé publicaciones en la marca de ${name}. Míralas y actualiza su marca con lo que veas.`
}

export function checkDraft(name: string): string {
  return `Comprueba la marca de ${name}: recrea 2 o 3 publicaciones suyas y compáralas.`
}

export function correctDraft(name: string): string {
  return `Sobre la marca de ${name}: `
}
