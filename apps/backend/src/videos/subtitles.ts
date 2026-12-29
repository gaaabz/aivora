import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import type { BrandStore } from "../brand/brand-store.ts"
import { rgbOf } from "../brand/color.ts"
import type { PixelSize } from "../images/png.ts"
import {
  groupWords,
  plainText,
  type SpokenLine,
  type SpokenWord,
  type Transcript,
  textOf,
} from "./speech.ts"
import { VIDEO_SUITE } from "./video-suite.ts"

export const SUBTITLES_FILE = "subtitles.ass"
export const FONTS_FOLDER = "fonts"
export const FLAT = "\\ybord0"

const BOLD = 700
const THINNEST = 400
const TALL = 1.6
const TEXT_PART = 0.08
const WORDS_PART = 0.13
const WORDS_AT_ONCE = 3
const EDGE = 0.09
const PADDING = 0.2
const SMALLER = 0.95
const UNKNOWN_WIDTH = 0.7
const NARROWER = [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5]
const PICTURE = /[\p{So}\p{Me}\p{Emoji_Modifier}]/u
const JOINER = /[\p{Cf}\p{Variation_Selector}]/u
const LONGEST_LINE = 36
const SHORTEST_CUE = 0.9
const WHITE = "#FFFFFF"
const BLACK = "#000000"

export interface Letter {
  readonly family: string
  readonly file: string
  readonly name: string
  readonly widthPart: number
}

export type IncludedLetter = Pick<Letter, "family" | "file">

export const SYSTEM_LETTER: IncludedLetter =
  process.platform === "darwin"
    ? { family: "Arial", file: "/System/Library/Fonts/Supplemental/Arial Bold.ttf" }
    : {
        family: "Segoe UI",
        file: join(process.env.SystemRoot ?? "C:\\Windows", "Fonts", "segoeuib.ttf"),
      }

export interface Ruler {
  draws(char: string): boolean
  width(text: string): number
}

interface Space {
  readonly size: number
  readonly room: number
  readonly height: number
}

export interface Layer {
  readonly styles: readonly string[]
  readonly events: readonly string[]
}

export interface SpokenPart {
  readonly from: number
  readonly seconds: number
  readonly cuts?: readonly { readonly start: number; readonly end: number }[]
  readonly transcript: Transcript | undefined
}

export interface Cue {
  readonly start: number
  readonly end: number
  readonly lines: readonly string[]
}

export interface WordCue extends Pick<Cue, "start" | "end"> {
  readonly size: number
  readonly lines: readonly SpokenLine[]
}

function tablesOf(data: Buffer): ReadonlyMap<string, number> {
  return new Map(
    Array.from({ length: data.readUInt16BE(4) }, (_, index) => {
      const at = 12 + index * 16
      return [data.toString("latin1", at, at + 4), data.readUInt32BE(at + 8)]
    }),
  )
}

function heightOf(data: Buffer, metrics: number): number {
  return data.readUInt16BE(metrics + 74) + data.readUInt16BE(metrics + 76)
}

function letterOf(family: string, file: string): Letter | undefined {
  try {
    const data = readFileSync(file)
    const tables = tablesOf(data)
    const [metrics, names] = [tables.get("OS/2"), tables.get("name")]
    if (metrics === undefined || names === undefined) return undefined
    if (data.readUInt16BE(metrics + 4) < THINNEST) return undefined
    const texts = names + data.readUInt16BE(names + 4)
    for (let index = 0; index < data.readUInt16BE(names + 2); index += 1) {
      const at = names + 6 + index * 12
      if (data.readUInt16BE(at) !== 3 || data.readUInt16BE(at + 6) !== 1) continue
      const start = texts + data.readUInt16BE(at + 10)
      const raw = Buffer.from(data.subarray(start, start + data.readUInt16BE(at + 8)))
      const name = raw.swap16().toString("utf16le")
      if (!/^[\p{L}\p{N} ._+&'-]+$/u.test(name)) return undefined
      const widthPart = data.readInt16BE(metrics + 2) / heightOf(data, metrics)
      return { family, file, name, widthPart }
    }
  } catch {}
  return undefined
}

function glyphIn(data: Buffer, table: number, code: number): number {
  const format = data.readUInt16BE(table)
  if (format === 12) {
    const end = table + 16 + 12 * data.readUInt32BE(table + 12)
    for (let at = table + 16; at < end; at += 12) {
      const start = data.readUInt32BE(at)
      if (code >= start && code <= data.readUInt32BE(at + 4)) {
        return data.readUInt32BE(at + 8) + code - start
      }
    }
  }
  if (format === 4) {
    const length = data.readUInt16BE(table + 6)
    for (let at = table + 14; at < table + 14 + length; at += 2) {
      if (code > data.readUInt16BE(at)) continue
      const start = data.readUInt16BE(at + length + 2)
      if (code < start) return 0
      const offsetAt = at + 3 * length + 2
      const offset = data.readUInt16BE(offsetAt)
      const glyph = offset === 0 ? code : data.readUInt16BE(offsetAt + offset + 2 * (code - start))
      return glyph === 0 ? 0 : (glyph + data.readUInt16BE(at + 2 * length + 2)) & 0xffff
    }
  }
  return 0
}

function glyphWidths(file: string): (code: number) => number | undefined {
  const data = readFileSync(file)
  const tables = tablesOf(data)
  const [metrics = 0, map = 0, header = 0, sides = 0] = ["OS/2", "cmap", "hhea", "hmtx"].map(
    (name) => tables.get(name),
  )
  const height = heightOf(data, metrics)
  const measured = data.readUInt16BE(header + 34)
  const maps = Array.from(
    { length: data.readUInt16BE(map + 2) },
    (_, index) => map + data.readUInt32BE(map + 8 + index * 8),
  )
  return (code) => {
    const glyph = maps.map((table) => glyphIn(data, table, code)).find((found) => found !== 0)
    if (glyph === undefined) return undefined
    return data.readUInt16BE(sides + 4 * Math.min(glyph, measured - 1)) / height
  }
}

export function rulerOf({ file }: Letter): Ruler {
  const known = new Map<string, number | undefined>()
  let measure: ReturnType<typeof glyphWidths> = () => undefined
  try {
    measure = glyphWidths(file)
  } catch {}
  const widthOf = (char: string) => {
    if (!known.has(char)) {
      let width: number | undefined
      try {
        width = measure(char.codePointAt(0) ?? 0)
      } catch {}
      known.set(char, width)
    }
    return known.get(char)
  }
  return {
    draws: (char) => widthOf(char) !== undefined,
    width: (text) => [...text].reduce((sum, char) => sum + (widthOf(char) ?? UNKNOWN_WIDTH), 0),
  }
}

export function drawable(text: string, ruler: Ruler) {
  const chars = [...text.normalize("NFC")].filter((char) => !JOINER.test(char))
  const kept = chars.filter((char) => !PICTURE.test(char) || ruler.draws(char))
  return { text: plainText(kept.join("")), lost: kept.length < chars.length }
}

function distanceToBold(weight: string): number {
  const [from = 400, to = from] = weight.split(" ").map(Number)
  return Math.max(0, from - BOLD, BOLD - to)
}

export function chooseLetter(
  brand: Pick<BrandStore, "sheet" | "ownFonts">,
  clientId: string,
  bundled: string | undefined,
  included: IncludedLetter,
): Letter {
  const own = brand.ownFonts(clientId)
  const known = [
    { ...included, weight: String(BOLD), style: "normal" },
    ...own.filter(({ format }) => format !== "woff2"),
    ...(bundled === undefined
      ? []
      : VIDEO_SUITE.browser.fonts.map((font) => ({ ...font, file: join(bundled, font.file) }))),
  ].filter(({ style }) => style === "normal")
  const families = [
    ...brand
      .sheet(clientId)
      .items.flatMap(({ value }) => (value.kind === "font" ? [value.family] : [])),
    ...own.map(({ family }) => family),
  ]
  for (const family of families) {
    const files = known
      .filter((font) => font.family.toLowerCase() === family.toLowerCase())
      .sort((one, other) => distanceToBold(one.weight) - distanceToBold(other.weight))
    for (const { file } of files) {
      const letter = letterOf(family, file)
      if (letter !== undefined) return letter
    }
  }
  const letter = letterOf(included.family, included.file)
  if (letter === undefined) {
    throw new AgentToolError("not_saved", "No se pudo leer la letra de los subtítulos.")
  }
  return letter
}

export function spokenIn(parts: readonly SpokenPart[]): readonly SpokenWord[] {
  let before = 0
  return parts.flatMap(({ from, seconds, cuts = [], transcript }) => {
    const offset = before
    const moved = (time: number) => {
      const at = Math.min(Math.max(time - from, 0), seconds)
      return cuts.reduce(
        (left, { start, end }) => left - Math.max(0, Math.min(at, end) - start),
        offset + at,
      )
    }
    before = moved(from + seconds)
    return (transcript?.lines ?? []).flat().flatMap((word) => {
      const middle = (word.start + word.end) / 2
      if (word.text === "" || middle < from || middle >= from + seconds) return []
      return [{ ...word, start: moved(word.start), end: moved(word.end) }]
    })
  })
}

function halves(words: readonly SpokenWord[]) {
  const splits = words.slice(1).map((_word, index) => {
    const first = words.slice(0, index + 1)
    const second = words.slice(index + 1)
    const [one, other] = [textOf(first).length, textOf(second).length]
    const pause = /[,;:]$/.test(first.at(-1)?.text ?? "") ? 0.7 : 1
    return { first, second, longest: Math.max(one, other), cost: Math.max(one, other) * pause }
  })
  return splits.sort((one, other) => one.cost - other.cost)
}

function wrapped(words: readonly SpokenWord[], length: number): readonly string[] | undefined {
  if (words.length < 2 || textOf(words).length <= length) return [textOf(words)]
  const split = halves(words).find(({ longest }) => longest <= length)
  return split === undefined ? undefined : [textOf(split.first), textOf(split.second)]
}

function fitted(words: readonly SpokenWord[], length: number): readonly Omit<Cue, "end">[] {
  const lines = wrapped(words, length)
  if (lines !== undefined) return [{ start: words[0]?.start ?? 0, lines }]
  const [best] = halves(words)
  return best === undefined ? [] : [...fitted(best.first, length), ...fitted(best.second, length)]
}

export function cuesOf(
  words: readonly SpokenWord[],
  length: number,
  total: number,
): readonly Cue[] {
  return cuesIn(words, total, (phrase) => fitted(phrase, length))
}

function cuesIn<T extends { readonly start: number }>(
  words: readonly SpokenWord[],
  total: number,
  partsOf: (phrase: SpokenLine) => readonly T[],
): readonly (T & { readonly end: number })[] {
  const cues = groupWords(words).flatMap((phrase) => {
    const last = phrase.at(-1)?.end ?? 0
    const parts = partsOf(phrase)
    return parts.map((part, at) => ({ ...part, end: parts[at + 1]?.start ?? last }))
  })
  return cues.map((cue, at) => ({
    ...cue,
    end: Math.min(Math.max(cue.end, cue.start + SHORTEST_CUE), cues[at + 1]?.start ?? total),
  }))
}

export function fitIn<T extends { readonly text: string }>(
  words: readonly T[],
  { size, room, height }: Space,
  ruler: Ruler,
): { readonly size: number; readonly lines: readonly (readonly T[])[] } {
  const widthOf = (line: readonly T[]) => ruler.width(textOf(line))
  const wrap = (most: number) => {
    const lines: T[][] = []
    for (const word of words) {
      const line = lines.at(-1)
      if (line !== undefined && widthOf([...line, word]) <= most) line.push(word)
      else lines.push([word])
    }
    return lines
  }
  let letters = size
  while (true) {
    const most = room / letters
    const lines = wrap(most)
    const fits = (tried: readonly (readonly T[])[]) => tried.every((line) => widthOf(line) <= most)
    if (fits(lines) && (lines.length + 2 * PADDING) * letters <= height) {
      const even = NARROWER.map((part) => wrap(most * part)).findLast(
        (tried) => tried.length === lines.length && fits(tried),
      )
      return { size: Math.floor(letters), lines: even ?? lines }
    }
    letters *= SMALLER
  }
}

export function wordCuesOf(
  words: readonly SpokenWord[],
  size: PixelSize,
  ruler: Ruler,
  total: number,
): readonly WordCue[] {
  const { big, room } = placeIn(size)
  const space = { size: big, room, height: (2 + 2 * PADDING) * big }
  return cuesIn(words, total, (phrase) => {
    const count = Math.ceil(phrase.length / WORDS_AT_ONCE)
    const edge = (at: number) => Math.round((at * phrase.length) / count)
    return Array.from({ length: count }, (_, at) => {
      const part = phrase.slice(edge(at), edge(at + 1))
      return { start: part[0]?.start ?? 0, ...fitIn(part, space, ruler) }
    })
  })
}

function luminance(hex: string): number {
  const [red, green, blue] = rgbOf(hex).map((part) =>
    part <= 10 ? part / 3294.6 : ((part / 255 + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number]
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

export function readableOn(hex: string): string {
  const light = luminance(hex)
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? WHITE : BLACK
}

function assColor(hex: string): string {
  return `&H00${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`.toUpperCase()
}

function assTime(seconds: number): string {
  const hundredths = Math.round(seconds * 100)
  const pad = (value: number) => String(Math.floor(value)).padStart(2, "0")
  return `${Math.floor(hundredths / 360_000)}:${pad((hundredths / 6000) % 60)}:${pad((hundredths / 100) % 60)}.${pad(hundredths % 100)}`
}

export function assText(text: string): string {
  return text.replaceAll("\\", "\\\u2060").replace(/[{}]/g, "\\$&")
}

export function placeIn({ width, height }: PixelSize) {
  const tall = height / width >= TALL
  const least = Math.min(width, height)
  const side = Math.round(width * (tall ? 0.13 : 0.08))
  return {
    size: Math.round(least * TEXT_PART),
    big: Math.round(least * WORDS_PART),
    side,
    room: width - 2 * side,
    top: Math.round(height * (tall ? 0.15 : 0.08)),
    bottom: Math.round(height * (tall ? 0.27 : 0.08)),
  }
}

export function lineLength(size: PixelSize, { widthPart }: Letter): number {
  const { size: letters, room } = placeIn(size)
  return Math.min(LONGEST_LINE, Math.floor(room / (letters * widthPart)))
}

export function styleOf(
  name: string,
  letter: Letter,
  letters: number,
  box: string | undefined,
  size: PixelSize,
  padding = PADDING,
): string {
  const { side, bottom } = placeIn(size)
  const text = assColor(box === undefined ? WHITE : readableOn(box))
  const edge = assColor(box ?? BLACK)
  const style = [
    ...[name, letter.name, letters, text, text, edge, edge, -1, 0, 0, 0, 100, 100, 0, 0],
    ...[box === undefined ? 1 : 3, borderOf(letters, box, padding), 0, 2, side, side, bottom, 1],
  ].join(",")
  return `Style: ${style}`
}

export function borderOf(letters: number, box: string | undefined, padding = PADDING): number {
  return Math.round(letters * (box === undefined ? EDGE : padding))
}

export function eventOf(
  layer: number,
  style: string,
  start: number,
  end: number,
  text: string,
): string {
  return `Dialogue: ${layer},${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`
}

export function fixedLayer(
  cues: readonly Cue[],
  size: PixelSize,
  letter: Letter,
  box: string | undefined,
): Layer {
  return {
    styles: [styleOf("Aivora", letter, placeIn(size).size, box, size)],
    events: cues.map(({ start, end, lines }) =>
      eventOf(0, "Aivora", start, end, lines.map(assText).join("\\N")),
    ),
  }
}

export function wordsLayer(
  cues: readonly WordCue[],
  size: PixelSize,
  letter: Letter,
  color = WHITE,
): Layer {
  const { big } = placeIn(size)
  return {
    styles: [
      styleOf("Words", letter, big, undefined, size),
      styleOf("Said", letter, big, color, size, EDGE),
    ],
    events: cues.flatMap(({ end, size: letters, lines }) => {
      const words = lines.flat()
      return words.flatMap((said, at) => {
        const until = words[at + 1]?.start ?? end
        if (until <= said.start) return []
        const shown = lines.map((line) =>
          line
            .map((word) =>
              word === said
                ? `{\\rSaid\\fs${letters}${FLAT}}${assText(word.text)}{\\r\\fs${letters}}`
                : assText(word.text),
            )
            .join(" "),
        )
        return [eventOf(0, "Words", said.start, until, `{\\q2\\fs${letters}}${shown.join("\\N")}`)]
      })
    }),
  }
}

export function subtitlesDocument({ width, height }: PixelSize, layers: readonly Layer[]): string {
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...layers.flatMap(({ styles }) => styles),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...layers.flatMap(({ events }) => events),
    "",
  ].join("\n")
}
