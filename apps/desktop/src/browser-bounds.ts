import { type BrowserViewBounds, PUBLICATION_PAGE } from "@aivora/contracts"

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

export type BoundsCheck =
  | { readonly ok: true; readonly bounds: BrowserViewBounds | null }
  | { readonly ok: false; readonly message: string }

const FIELDS = ["x", "y", "width", "height"] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function checkViewBounds(value: unknown, viewport: ViewportSize | undefined): BoundsCheck {
  if (value === null) return { ok: true, bounds: null }
  if (!isRecord(value)) return { ok: false, message: "bounds must be an object or null" }
  const keys = Object.keys(value).sort()
  if (keys.join(",") !== [...FIELDS].sort().join(",")) {
    return { ok: false, message: "bounds must have exactly x, y, width and height" }
  }
  const numbers: Record<string, number> = {}
  for (const field of FIELDS) {
    const number = value[field]
    if (typeof number !== "number" || !Number.isFinite(number)) {
      return { ok: false, message: `bounds.${field} must be a finite number` }
    }
    if (number < 0) return { ok: false, message: `bounds.${field} must not be negative` }
    numbers[field] = number
  }
  const bounds: BrowserViewBounds = {
    x: numbers.x as number,
    y: numbers.y as number,
    width: numbers.width as number,
    height: numbers.height as number,
  }
  if (viewport !== undefined) {
    if (bounds.x + bounds.width > viewport.width || bounds.y + bounds.height > viewport.height) {
      return { ok: false, message: "bounds must lie within the window" }
    }
  }
  return { ok: true, bounds }
}

export function fitViewBounds(bounds: BrowserViewBounds, content: ViewportSize): BrowserViewBounds {
  const x = Math.min(Math.round(bounds.x), Math.max(0, Math.floor(content.width)))
  const y = Math.min(Math.round(bounds.y), Math.max(0, Math.floor(content.height)))
  const width = Math.max(0, Math.min(Math.round(bounds.width), Math.floor(content.width) - x))
  const height = Math.max(0, Math.min(Math.round(bounds.height), Math.floor(content.height) - y))
  return { x, y, width, height }
}

export interface FixedPagePlace {
  readonly bounds: BrowserViewBounds
  readonly scale: number
}

export function fixedPagePlace(area: BrowserViewBounds): FixedPagePlace | undefined {
  if (area.width < 1 || area.height < 1) return undefined
  const page = PUBLICATION_PAGE
  const scale = Math.min(area.width / page.width, area.height / page.height)
  const width = Math.max(1, Math.round(page.width * scale))
  const height = Math.max(1, Math.round(page.height * scale))
  const x = area.x + Math.floor((area.width - width) / 2)
  return { bounds: { x, y: area.y, width, height }, scale }
}
