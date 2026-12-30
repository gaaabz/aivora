import type { PieceMediaFile } from "@aivora/contracts"
import type { PixelSize } from "../images/png.ts"
import type { VideoSource } from "../library/media-converter.ts"
import { LEAST_SHOWN } from "./video-texts.ts"

export const ZOOM_LIMITS = {
  count: 40,
  minSeconds: 0.5,
  least: 1.05,
  most: 1.6,
  usual: 1.2,
} as const

export const SHOT_LIMITS = { count: 20, minSeconds: 1, maxSeconds: 15 } as const

export const ZOOM_KINDS = ["push", "cut"] as const

export const TRANSITIONS = ["dissolve", "slide", "zoom", "black"] as const

export type Transition = (typeof TRANSITIONS)[number]

const BOXES = {
  full: { left: 0, top: 0, right: 1, bottom: 1 },
  top: { left: 0, top: 0, right: 1, bottom: 0.5 },
  bottom: { left: 0, top: 0.5, right: 1, bottom: 1 },
  left: { left: 0, top: 0, right: 0.5, bottom: 1 },
  right: { left: 0.5, top: 0, right: 1, bottom: 1 },
} as const

export type ShotPlace = keyof typeof BOXES

export const SHOT_PLACES = Object.keys(BOXES) as readonly ShotPlace[]

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Zoom {
  readonly start: number
  readonly end: number
  readonly scale: number
  readonly kind: (typeof ZOOM_KINDS)[number]
  readonly x?: number | undefined
  readonly y?: number | undefined
}

export interface Shot {
  readonly media: PieceMediaFile
  readonly start: number
  readonly end: number
  readonly from: number
  readonly place: ShotPlace
  readonly focusX: number
  readonly focusY: number
}

export interface ShotInput extends Shot {
  readonly path: string
  readonly source?: VideoSource | undefined
}

export interface Placed {
  readonly shown: number
  readonly late: readonly number[]
  readonly shortened: readonly number[]
}

export function placedUntil<T extends { readonly start: number; readonly end: number }>(
  items: readonly T[],
  seconds: number,
) {
  const numbered = items.map((item, at) => ({ ...item, number: at + 1 }))
  const inside = numbered.filter(({ start }) => seconds - start >= LEAST_SHOWN)
  const numbers = (found: readonly { readonly number: number }[]) =>
    found.map(({ number }) => number)
  return {
    inside: inside.map((item) => ({ ...item, end: Math.min(item.end, seconds) })),
    placed: {
      shown: inside.length,
      late: numbers(numbered.filter(({ start }) => seconds - start < LEAST_SHOWN)),
      shortened: numbers(inside.filter(({ end }) => end - seconds >= LEAST_SHOWN)),
    },
  }
}

export function boxOf(place: ShotPlace, { width, height }: PixelSize) {
  const { left, top, right, bottom } = BOXES[place]
  const even = (side: number) => 2 * Math.round(side / 2)
  const [x, y] = [even(width * left), even(height * top)]
  return { x, y, width: even(width * right) - x, height: even(height * bottom) - y }
}

export function focusIn(
  { width, height }: PixelSize,
  own: PixelSize,
  whole: boolean,
  { x, y }: Point,
): Point {
  const sides = [width / own.width, height / own.height]
  const scale = whole ? Math.min(...sides) : Math.max(...sides)
  const along = (side: number, scaled: number, at: number) => {
    const hidden = Math.min(Math.max(scaled * at - side / 2, 0), Math.max(scaled - side, 0))
    const margin = Math.max(side - scaled, 0) / 2
    return Math.min(Math.max((scaled * at - hidden + margin) / side, 0), 1)
  }
  return { x: along(width, own.width * scale, x), y: along(height, own.height * scale, y) }
}

export function approach(
  { x, y }: Point,
  scale: number,
  frames: number,
  { first = 0, eased = true }: { first?: number; eased?: boolean } = {},
): string {
  const last = Math.max(1, frames - 1)
  const part = `st(0,min(1,(in-1+${first})/${last}))`
  const grown = `st(1,${(scale - 1).toFixed(4)}*${eased ? "ld(0)*ld(0)*(3-2*ld(0))" : "ld(0)"})`
  const cut = (side: string, kept: number) =>
    `${part};${grown};${side}*${kept.toFixed(4)}*ld(1)/(1+ld(1))`
  const [left, top] = [`'${cut("W", x)}'`, `'${cut("H", y)}'`]
  const far = (side: string, kept: number) =>
    `'${part};${grown};${side}-${side}*${kept.toFixed(4)}*ld(1)/(1+ld(1))'`
  const [right, bottom] = [far("W", 1 - x), far("H", 1 - y)]
  const corners = [left, top, right, top, left, bottom, right, bottom]
  const named = corners.map(
    (value, at) => `${at % 2 === 0 ? "x" : "y"}${Math.floor(at / 2)}=${value}`,
  )
  return `perspective=${named.join(":")}:interpolation=cubic:eval=frame`
}
