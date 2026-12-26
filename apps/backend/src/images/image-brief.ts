export const REFERENCE_ROLES = ["product", "logo", "style", "other"] as const
export type ReferenceRole = (typeof REFERENCE_ROLES)[number]

export interface ImageBrief {
  readonly prompt: string
  readonly asset: string
  readonly ratio: string
  readonly edits: boolean
  readonly roles: readonly ReferenceRole[]
  readonly texts: readonly string[]
}

const ROLES: Readonly<Record<ReferenceRole, string>> = {
  product:
    "the real product. Keep its shape, proportions, parts, amount, colours, artwork and every word of its label exactly.",
  logo: "the real logo. Reproduce it exactly, without redrawing it; it appears once, small.",
  style:
    "style reference only, for palette, finish, type, layout and mood. Do not copy its texts, products or people.",
  other: "supporting reference. Take from it only what this brief says.",
}

function textLines(edits: boolean, texts: readonly string[]): string[] {
  if (texts.length === 0) {
    return edits ? [] : ["Text: none added. Only the lettering a real product already has."]
  }
  return [
    edits
      ? "Text to add or correct (verbatim), crisp and perfectly spelled, one per line:"
      : "Text (verbatim), crisp and perfectly spelled, one per line, the biggest first:",
    ...texts.map((text) => `"${text}"`),
  ]
}

export function imageBrief({ prompt, asset, ratio, edits, roles, texts }: ImageBrief): string {
  const inputs = [
    ...(edits ? ["the image to edit."] : []),
    ...roles.map((role) => ROLES[role]),
  ].map((use, index) => `Image ${index + 1}: ${use}`)
  return [
    `Asset type: ${asset}, ${ratio} aspect ratio (width:height), full bleed, without borders`,
    ...(inputs.length === 0 ? [] : ["Input images:", ...inputs]),
    prompt.trim(),
    ...textLines(edits, texts),
    edits
      ? "Constraints: change only what this brief asks. Keep every other text, object, colour and position of Image 1 exactly as it is. Add no other text, prices, badges, logos or watermarks."
      : "Constraints: each text appears exactly once, with its spelling, accents and language unchanged. No other text, prices, badges, logos or watermarks. Generous margins, nothing important cropped or touching an edge.",
  ].join("\n")
}
