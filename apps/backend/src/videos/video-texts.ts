import type { PixelSize } from "../images/png.ts"
import {
  assText,
  borderOf,
  drawable,
  eventOf,
  FLAT,
  fitIn,
  type Layer,
  type Letter,
  placeIn,
  type Ruler,
  styleOf,
} from "./subtitles.ts"

export const TEXT_LIMITS = { count: 20, length: 100, minSeconds: 1 } as const

export const TEXT_SIZES = { small: 0.07, medium: 0.11, large: 0.16 } as const

export const TEXT_PLACES = ["top", "center", "bottom"] as const

export const TEXT_ANIMATIONS = ["fade", "slide", "pop", "none"] as const

const ALIGNMENT = { top: 8, center: 5, bottom: 2 } as const
const STYLE = "Text"
const ANIMATED = 0.3
export const LEAST_SHOWN = 0.5
const UNDER_FIXED = 3.2
const UNDER_WORDS = 2.7

export interface VideoText {
  readonly text: string
  readonly start: number
  readonly end: number
  readonly place: (typeof TEXT_PLACES)[number]
  readonly size: keyof typeof TEXT_SIZES
  readonly animation: (typeof TEXT_ANIMATIONS)[number]
}

export interface PlacedTexts {
  readonly shown: readonly VideoText[]
  readonly late: readonly string[]
  readonly shortened: readonly string[]
  readonly withoutEmoji: readonly string[]
}

type Moment = Pick<VideoText, "start" | "end">

export function together(one: Moment, other: Moment): boolean {
  return one.start < other.end && other.start < one.end
}

export function textsUntil(
  texts: readonly VideoText[],
  seconds: number,
  ruler: Ruler,
): PlacedTexts {
  const late = texts.filter(({ start }) => seconds - start < LEAST_SHOWN)
  const inside = texts
    .filter((text) => !late.includes(text))
    .map((asked) => ({ asked, ...drawable(asked.text, ruler) }))
  const named = (found: readonly Pick<VideoText, "text">[]) => found.map(({ text }) => text)
  return {
    shown: inside.flatMap(({ asked, text }) =>
      text === "" ? [] : [{ ...asked, text, end: Math.min(asked.end, seconds) }],
    ),
    late: named(late),
    shortened: named(
      inside.map(({ asked }) => asked).filter(({ end }) => end - seconds >= LEAST_SHOWN),
    ),
    withoutEmoji: named(inside.filter(({ lost }) => lost).map(({ asked }) => asked)),
  }
}

export function subtitlesHeight(size: PixelSize, words: boolean): number {
  const { size: letters, big } = placeIn(size)
  return words ? UNDER_WORDS * big : UNDER_FIXED * letters
}

export function textsLayer(
  texts: readonly VideoText[],
  frame: PixelSize,
  letter: Letter,
  ruler: Ruler,
  box: string | undefined,
  taken: number,
): Layer {
  const { side, room, top, bottom } = placeIn(frame)
  const free = frame.height - top - bottom - taken
  const x = Math.round(frame.width / 2)
  const heights = { top, center: Math.round(top + free / 2), bottom: Math.round(top + free) }
  const events = texts.flatMap((text) => {
    const { start, end, place, animation } = text
    const alone = !texts.some((other) => other !== text && together(text, other))
    const { size, lines } = fitIn(
      text.text.split(" ").map((word) => ({ text: word })),
      {
        size: Math.min(frame.width, frame.height) * TEXT_SIZES[text.size],
        room,
        height: free / (alone ? 2 : 3),
      },
      ruler,
    )
    const written = lines.map((line) => line.map((word) => assText(word.text)).join(" "))
    const look = `\\an${ALIGNMENT[place]}\\q2\\fs${size}\\bord${borderOf(size, box)}${box === undefined ? "" : FLAT}`
    const put = (from: number, until: number, moves: string) =>
      eventOf(1, STYLE, from, until, `{${look}${moves}}${written.join("\\N")}`)
    const y = heights[place]
    const seconds = Math.min(ANIMATED, (end - start) / 3)
    const fast = Math.round(seconds * 1000)
    const still = `\\pos(${x},${y})`
    if (animation === "none") return [put(start, end, still)]
    if (animation === "slide") {
      const far = Math.round(side / 2)
      const leaves = end - seconds
      return [
        put(start, leaves, `\\move(${x - far},${y},${x},${y},0,${fast})\\fad(${fast},0)`),
        put(leaves, end, `\\move(${x},${y},${x + far},${y},0,${fast})\\fad(0,${fast})`),
      ]
    }
    const fade = `${still}\\fad(${fast},${fast})`
    if (animation === "fade") return [put(start, end, fade)]
    const total = Math.round((end - start) * 1000)
    const [small, whole] = ["\\fscx80\\fscy80", "\\fscx100\\fscy100"]
    const pop = `${small}\\t(0,${fast},${whole})\\t(${total - fast},${total},${small})`
    return [put(start, end, `${fade}${pop}`)]
  })
  return { styles: [styleOf(STYLE, letter, placeIn(frame).size, box, frame)], events }
}
