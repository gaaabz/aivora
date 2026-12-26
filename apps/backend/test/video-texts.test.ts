import { describe, expect, it } from "vitest"

import type { PixelSize } from "../src/images/png.ts"
import type { Letter, Ruler } from "../src/videos/subtitles.ts"
import { VIDEO_SHAPES } from "../src/videos/video-edit.ts"
import {
  subtitlesHeight,
  TEXT_LIMITS,
  TEXT_PLACES,
  TEXT_SIZES,
  textsLayer,
  textsUntil,
  together,
  type VideoText,
} from "../src/videos/video-texts.ts"

const LETTER: Letter = { family: "Marca", name: "Marca", file: "marca.ttf", widthPart: 0.5 }
const RULER: Ruler = { draws: (char) => char !== "🎉", width: (text) => text.length * 0.5 }
const TALL: PixelSize = VIDEO_SHAPES["9:16"]
const text = (changes: Partial<VideoText> = {}): VideoText => ({
  ...{ text: "Pan de maíz", start: 1, end: 5, place: "top", size: "medium", animation: "none" },
  ...changes,
})
const eventsOf = (texts: readonly VideoText[], frame = TALL, taken = 0, box?: string) =>
  textsLayer(texts, frame, LETTER, RULER, box, taken).events
const shapeOf = (event: string) => {
  const [, size = 0] = /\\fs(\d+)/.exec(event) ?? []
  const [, x = 0, y = 0] = /\\pos\((\d+),(\d+)\)/.exec(event) ?? []
  const lines = (event.split("}").at(-1) ?? "").split("\\N")
  return { size: Number(size), x: Number(x), y: Number(y), lines }
}

describe("the texts over a video", () => {
  const long = "PALABRA ".repeat(12).trim().padEnd(TEXT_LIMITS.length, "S")

  it("stay inside, split into lines, in every shape, size and place", () => {
    for (const frame of Object.values(VIDEO_SHAPES)) {
      const tall = frame.height / frame.width > 1.6
      const room = frame.width * (tall ? 0.74 : 0.84) + 1
      for (const size of Object.keys(TEXT_SIZES) as VideoText["size"][]) {
        for (const words of [false, true]) {
          const taken = subtitlesHeight(frame, words)
          const all = TEXT_PLACES.map((place) => text({ text: long, place, size }))
          const [top, center, bottom] = eventsOf(all, frame, taken).map(shapeOf)
          if (top === undefined || center === undefined || bottom === undefined) throw new Error()
          for (const { size: letters, lines, x } of [top, center, bottom]) {
            expect(x).toBe(frame.width / 2)
            for (const line of lines) expect(RULER.width(line) * letters).toBeLessThanOrEqual(room)
          }
          const tallOf = ({ size: letters, lines }: typeof top) => letters * lines.length
          expect(top.y).toBeGreaterThanOrEqual(Math.floor(frame.height * (tall ? 0.15 : 0.08)))
          expect(top.y + tallOf(top)).toBeLessThan(center.y - tallOf(center) / 2)
          expect(center.y + tallOf(center) / 2).toBeLessThan(bottom.y - tallOf(bottom))
          const end = frame.height * (tall ? 0.73 : 0.92)
          expect(bottom.y + taken).toBeLessThanOrEqual(end + 1)
        }
      }
    }
  })

  it("rise over the subtitles only when there are subtitles", () => {
    const at = (taken: number) =>
      shapeOf(eventsOf([text({ place: "bottom" })], TALL, taken)[0] ?? "").y
    expect(at(0)).toBe(1920 - 518)
    expect(at(subtitlesHeight(TALL, true))).toBeLessThan(1920 - 518 - 2 * 140)
  })

  it("enter and leave with each animation, and never outside their seconds", () => {
    const one = (animation: VideoText["animation"], end = 5) => eventsOf([text({ animation, end })])
    expect(one("none")[0]).not.toContain("\\fad")
    expect(one("fade")[0]).toContain("\\fad(300,300)")
    expect(one("pop")[0]).toContain("\\t(3700,4000,\\fscx80\\fscy80)")
    expect(one("fade", 1.6)[0]).toContain("\\fad(200,200)")
    const slide = one("slide")
    expect(slide).toHaveLength(2)
    expect(slide[0]).toContain("0:00:01.00,0:00:04.70")
    expect(slide[1]).toContain("0:00:04.70,0:00:05.00")
    expect(slide[1]).toContain("\\move(540,288,610,288,0,300)\\fad(0,300)")
  })

  it("can never be a style order or another line of the file", () => {
    const evil = "{\\pos(0,0)}\\NDialogue:"
    const [event] = eventsOf([text({ text: evil })])
    expect(event).toContain("\\{\\\u2060pos(0,0)\\}\\\u2060NDialogue:")
    expect(event).not.toContain("\n")
  })

  it("take the colour of the brand with letters that are read on it", () => {
    const style = (box?: string) => textsLayer([], TALL, LETTER, RULER, box, 0).styles[0]
    expect(style("#FDE047")).toContain("&H00000000,&H00000000,&H0047E0FD")
    expect(style()).toContain("&H00FFFFFF,&H00FFFFFF,&H00000000")
  })
})

describe("the seconds of the texts", () => {
  it("are those of the finished video: a late one is left out and a long one ends with it", () => {
    const { shown, late, shortened } = textsUntil(
      [
        text(),
        text({ text: "Oferta", start: 6, end: 20 }),
        text({ text: "Tarde", start: 9.8, end: 12 }),
      ],
      10,
      RULER,
    )
    expect(shown.map(({ end }) => end)).toEqual([5, 10])
    expect(late).toEqual(["Tarde"])
    expect(shortened).toEqual(["Oferta"])
  })

  it("say which ones lost an emoji and leave out the ones with nothing else", () => {
    const asked = [text({ text: "Hoy 🎉 abrimos" }), text({ text: "🎉" })]
    const { shown, withoutEmoji } = textsUntil(asked, 10, RULER)
    expect(shown.map((entry) => entry.text)).toEqual(["Hoy abrimos"])
    expect(withoutEmoji).toEqual(["Hoy 🎉 abrimos", "🎉"])
  })

  it("cross only when both are on screen", () => {
    expect(together(text(), text({ start: 5, end: 6 }))).toBe(false)
    expect(together(text(), text({ start: 4.9, end: 6 }))).toBe(true)
  })
})
