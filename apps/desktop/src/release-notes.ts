import type { AppUpdateNotes } from "@aivora/contracts"

const MAX_ITEMS = 8
const MAX_ITEM_LENGTH = 220

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["nbsp", " "],
  ["quot", '"'],
])

function decodeEntity(entity: string): string {
  const named = NAMED_ENTITIES.get(entity)
  if (named !== undefined) return named
  const code = entity.startsWith("#x")
    ? Number.parseInt(entity.slice(2), 16)
    : entity.startsWith("#")
      ? Number.parseInt(entity.slice(1), 10)
      : Number.NaN
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : `&${entity};`
}

function stripMarkup(input: string): string {
  return input
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level: string) => `\n${"#".repeat(Number(level))} `)
    .replace(/<\/(?:p|div|li|h[1-6]|ul|ol|blockquote)>/gi, "\n")
    .replace(/<(?=[a-z!/])[^>]*>/gi, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/&([a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, (_, entity: string) => decodeEntity(entity))
    .replace(/\*\*([^*]+)\*\*/g, "$1")
}

function isIgnored(line: string): boolean {
  return (
    line === "" ||
    line === "what's changed" ||
    line === "whats changed" ||
    line.startsWith("compare: ") ||
    line.includes("/compare/") ||
    /^full changelog: \S+\.\.\.\S+$/.test(line)
  )
}

function shorten(item: string): string {
  if (item.length <= MAX_ITEM_LENGTH) return item
  const cut = item.slice(0, MAX_ITEM_LENGTH - 3).replace(/\p{Surrogate}$/u, "")
  return `${cut.trimEnd()}...`
}

export function releaseNotes(note: unknown): AppUpdateNotes {
  if (typeof note !== "string") return { items: [], totalItems: 0 }
  const items: string[] = []
  for (const line of stripMarkup(note).split("\n")) {
    const item = line
      .trim()
      .replace(/^[-*]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/\s+/g, " ")
    const plain = item
      .toLowerCase()
      .replace(/[*_`#]/g, "")
      .trim()
    if (plain === "new contributors" || plain === "full changelog") break
    if (/^#{1,6}\s+/.test(item) || isIgnored(plain)) continue
    items.push(shorten(item))
  }
  return { items: items.slice(0, MAX_ITEMS), totalItems: items.length }
}
