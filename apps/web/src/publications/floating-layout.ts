import { PUBLICATION_PAGE } from "@aivora/contracts"

export const FLOATING_GAP = 12
export const FLOATING_INSET = 8
export const FLOATING_BAR = 48
export const FLOATING_DEFAULT_WIDTH = 320
export const FLOATING_MIN_WIDTH = 240
const DRAG_SLOP = 6
const ASPECT = PUBLICATION_PAGE.width / PUBLICATION_PAGE.height

export const FLOATING_KEY = "aivora.publication-browser"

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Size {
  readonly width: number
  readonly height: number
}

export interface Edges {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface FloatingChoice {
  readonly width: number
  readonly position?: Point
}

export interface FloatingSpace {
  readonly container: Size
  readonly composer?: Edges | undefined
}

export interface FloatingFrame extends Point, Size {
  readonly page: Size
}

export const RESIZE_DIRECTIONS = ["n", "s", "w", "e", "nw", "ne", "sw", "se"] as const
export type ResizeDirection = (typeof RESIZE_DIRECTIONS)[number]

const DEFAULT_CHOICE: FloatingChoice = { width: FLOATING_DEFAULT_WIDTH }

const between = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(value, max))

function sized(wanted: number, room: Size, chrome: number): Size & { readonly page: Size } {
  const width = Math.max(
    1,
    Math.round(
      Math.min(
        Math.max(wanted, FLOATING_MIN_WIDTH),
        room.width - FLOATING_INSET * 2,
        (room.height - chrome - FLOATING_INSET) * ASPECT,
      ),
    ),
  )
  const height = Math.max(1, Math.round(width / ASPECT))
  return {
    width: width + FLOATING_INSET * 2,
    height: height + chrome + FLOATING_INSET,
    page: { width, height },
  }
}

export function floatingFrame(
  { width, position }: FloatingChoice,
  { container, composer }: FloatingSpace,
  chrome: number,
  grown = false,
): FloatingFrame {
  const within = (floor: number): FloatingFrame => {
    const room = { width: container.width - FLOATING_GAP * 2, height: floor - FLOATING_GAP * 2 }
    const size = sized(grown ? PUBLICATION_PAGE.width : width, room, chrome)
    const right = container.width - FLOATING_GAP - size.width
    return {
      ...size,
      x: between(position?.x ?? right, FLOATING_GAP, Math.max(FLOATING_GAP, right)),
      y: between(
        position?.y ?? FLOATING_GAP,
        FLOATING_GAP,
        Math.max(FLOATING_GAP, floor - FLOATING_GAP - size.height),
      ),
    }
  }
  const free = within(container.height)
  return composer !== undefined && overlaps(edgesOf(free), composer) ? within(composer.top) : free
}

export function edgesOf({ x, y, width, height }: Point & Size): Edges {
  return { left: x, top: y, right: x + width, bottom: y + height }
}

export function overlaps(one: Edges, other: Edges): boolean {
  return (
    one.left < other.right &&
    one.right > other.left &&
    one.top < other.bottom &&
    one.bottom > other.top
  )
}

export function resizedChoice(
  start: FloatingFrame,
  direction: ResizeDirection,
  delta: Point,
  { container, composer }: FloatingSpace,
  chrome: number,
): FloatingChoice {
  const west = direction.includes("w")
  const north = direction.includes("n")
  const sideways = west || direction.includes("e")
  const upright = north || direction.includes("s")
  const wider = west ? -delta.x : delta.x
  const taller = north ? -delta.y : delta.y
  const growth =
    sideways && upright
      ? (ASPECT * (ASPECT * wider + taller)) / (ASPECT ** 2 + 1)
      : sideways
        ? wider
        : taller * ASPECT
  const { left, top, right, bottom } = edgesOf(start)
  const beside =
    composer !== undefined && left < composer.right && right > composer.left && top < composer.top
  const floor = beside ? composer.top : container.height
  const size = sized(
    start.page.width + growth,
    {
      width: (west ? right : container.width - left) - FLOATING_GAP,
      height: (north ? bottom : floor - top) - FLOATING_GAP,
    },
    chrome,
  )
  return {
    width: size.page.width,
    position: { x: west ? right - size.width : left, y: north ? bottom - size.height : top },
  }
}

export interface FloatingGesture {
  readonly pointerId: number
  readonly from: Point
  readonly frame: FloatingFrame
  readonly direction: ResizeDirection | null
  readonly moved: boolean
}

export function gestureStep(
  gesture: FloatingGesture,
  pointer: {
    readonly pointerId: number
    readonly buttons: number
    readonly clientX: number
    readonly clientY: number
  },
  space: FloatingSpace,
  chrome: number,
): FloatingChoice | "ignore" | "end" {
  if (pointer.pointerId !== gesture.pointerId) return "ignore"
  if ((pointer.buttons & 1) === 0) return "end"
  const { frame, from, direction } = gesture
  const delta = { x: pointer.clientX - from.x, y: pointer.clientY - from.y }
  if (!gesture.moved && Math.hypot(delta.x, delta.y) < DRAG_SLOP) return "ignore"
  if (direction !== null) return resizedChoice(frame, direction, delta, space, chrome)
  return { width: frame.page.width, position: { x: frame.x + delta.x, y: frame.y + delta.y } }
}

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -FLOATING_GAP, y: 0 },
  ArrowRight: { x: FLOATING_GAP, y: 0 },
  ArrowUp: { x: 0, y: -FLOATING_GAP },
  ArrowDown: { x: 0, y: FLOATING_GAP },
}

export function keyChoice(
  frame: FloatingFrame,
  key: string,
  resizing: boolean,
  space: FloatingSpace,
  chrome: number,
): FloatingChoice | undefined {
  const delta = Object.hasOwn(ARROWS, key) ? ARROWS[key] : undefined
  if (delta === undefined) return undefined
  if (resizing) return resizedChoice(frame, delta.x === 0 ? "s" : "e", delta, space, chrome)
  return { width: frame.page.width, position: { x: frame.x + delta.x, y: frame.y + delta.y } }
}

const isLength = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0

export function readFloatingChoice(storage: Storage | undefined): FloatingChoice {
  try {
    const stored = JSON.parse(storage?.getItem(FLOATING_KEY) ?? "null") as {
      width?: unknown
      position?: { x?: unknown; y?: unknown }
    } | null
    if (!isLength(stored?.width)) return DEFAULT_CHOICE
    const { x, y } = stored.position ?? {}
    return { width: stored.width, ...(isLength(x) && isLength(y) ? { position: { x, y } } : {}) }
  } catch {
    return DEFAULT_CHOICE
  }
}

export function saveFloatingChoice(storage: Storage | undefined, choice: FloatingChoice): void {
  try {
    storage?.setItem(FLOATING_KEY, JSON.stringify(choice))
  } catch {
    return
  }
}
