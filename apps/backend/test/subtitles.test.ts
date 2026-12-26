import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"

import {
  corrected,
  groupWords,
  listenArgs,
  type SpokenWord,
  transcriptOf,
} from "../src/videos/speech.ts"
import {
  cuesOf,
  drawable,
  fixedLayer,
  type Letter,
  lineLength,
  type Ruler,
  readableOn,
  rulerOf,
  spokenIn,
  subtitlesDocument,
  wordCuesOf,
  wordsLayer,
} from "../src/videos/subtitles.ts"
import { ttfOf } from "./lib/font.ts"

const LETTER: Letter = { family: "Marca", name: "Marca", file: "marca.ttf", widthPart: 0.42 }
const TALL = { width: 1080, height: 1920 }
const said = (text: string, start = 0, each = 0.4): readonly SpokenWord[] =>
  text.split(" ").map((word, at) => ({
    text: word,
    start: start + at * each,
    end: start + (at + 1) * each,
  }))
const transcript = (...lines: readonly (readonly SpokenWord[])[]) => ({ language: "es", lines })

describe("what the engine heard", () => {
  it("gives the name of the client as one short line, never as options", () => {
    const tools = { cli: "cli", model: "model.bin", detector: "vad.bin", font: "font.ttf" }
    const args = (name?: string) => listenArgs(tools, ".", "auto", name)
    const plain = args()
    expect(plain).not.toContain("--prompt")
    expect(args(" \n ")).toEqual(plain)
    expect(args("Ñandú\r\n-tr\u2028\u001a-l\0en")).toEqual([
      ...plain,
      "--prompt",
      "Ñandú -tr -l en",
    ])
    expect(args("ñ".repeat(500)).at(-1)).toHaveLength(120)
  })

  it("joins the pieces of a word, limits the last one and marks the doubts", () => {
    const piece = (text: string, from: number, to: number, p = 0.9) => ({
      text,
      offsets: { from, to },
      tokens: [
        { text: "[_BEG_]", p: 0.1 },
        { text, p },
      ],
    })
    const { language, lines } = transcriptOf({
      result: { language: "es" },
      transcription: [
        piece("", 0, 100),
        piece(" Ñan", 100, 300),
        piece("dú.", 300, 500, 0.2),
        piece(" Adiós", 2000, 9000),
      ],
    })
    expect(language).toBe("es")
    expect(lines).toEqual([
      [{ text: "Ñandú.", start: 0.1, end: 0.5, unsure: true }],
      [{ text: "Adiós", start: 2, end: 3 }],
    ])
    expect(transcriptOf("roto")).toEqual({ language: "", lines: [] })
  })

  it("keeps the seconds of a corrected line, also with other words", () => {
    const known = transcript(said("uno dos"), said("tres", 2))
    const { lines } = corrected(known, [
      { line: 1, text: "uno dos\ntres cuatro" },
      { line: 2, text: "" },
    ])
    expect(lines[0]).toHaveLength(4)
    expect(lines[0]?.[0]?.start).toBe(0)
    expect(lines[0]?.at(-1)?.end).toBeCloseTo(0.8)
    expect(spokenIn([{ from: 0, seconds: 9, transcript: { language: "es", lines } }])).toHaveLength(
      4,
    )
  })

  it("leaves an emoji with the sentence it closes", () => {
    const lines = groupWords(said("¿Vienes hoy? 😀 Te espero"))
    expect(lines.map((line) => line.map(({ text }) => text).join(" "))).toEqual([
      "¿Vienes hoy? 😀",
      "Te espero",
    ])
  })
})

describe("the subtitles", () => {
  it("follow the cuts and the order of the clips", () => {
    const one = transcript(said("a b c d e", 0, 1))
    const words = spokenIn([
      { from: 3, seconds: 2, transcript: one },
      { from: 0, seconds: 1, transcript: undefined },
      { from: 0, seconds: 1, transcript: one },
    ])
    expect(words.map(({ text, start }) => [text, start])).toEqual([
      ["d", 0],
      ["e", 1],
      ["a", 3],
    ])
  })

  it("follow the voice after the silences are cut, without losing a word", () => {
    const one = transcript([
      { text: "a", start: 3, end: 4 },
      { text: "b", start: 4.5, end: 5.5 },
      { text: "c", start: 8, end: 8.5 },
    ])
    const cuts = [
      { start: 0, end: 0.5 },
      { start: 2.75, end: 5 },
    ]
    const words = spokenIn([
      { from: 2, seconds: 7, cuts, transcript: one },
      { from: 3, seconds: 1, transcript: one },
    ])
    expect(words.map(({ text, start, end }) => [text, start, end])).toEqual([
      ["a", 0.5, 1.5],
      ["b", 2, 2.25],
      ["c", 3.25, 3.75],
      ["a", 4.25, 5.25],
    ])
  })

  it("have at most two lines that fit and never overlap", () => {
    const length = lineLength(TALL, LETTER)
    const text =
      "Ven con tu mamá o con un compañero y prueba el pan de maíz recién hecho en la avenida Los Álamos"
    const cues = cuesOf(said(text), length, 60)
    expect(cues.length).toBeGreaterThan(1)
    expect(cues.flatMap(({ lines }) => lines).join(" ")).toBe(text)
    for (const [at, { start, end, lines }] of cues.entries()) {
      expect(lines.length).toBeLessThanOrEqual(2)
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(length)
      expect(end).toBeGreaterThan(start)
      expect(end).toBeLessThanOrEqual(cues[at + 1]?.start ?? 60)
    }
  })

  it("escape the text, which can never be a style order", () => {
    const evil = "{\\pos(0,0)}\\N"
    const cues = [{ start: 0, end: 61.5, lines: [evil, "¿Qué?"] }]
    const document = subtitlesDocument(TALL, [fixedLayer(cues, TALL, LETTER, undefined)])
    const event = document.split("\n").find((line) => line.startsWith("Dialogue"))
    expect(event).toContain("0:00:00.00,0:01:01.50")
    expect(event).toContain("\\{\\\u2060pos(0,0)\\}\\\u2060N\\N¿Qué?")
  })

  it("stay away from the buttons and are readable on any colour", () => {
    const style = (box?: string) =>
      subtitlesDocument(TALL, [fixedLayer([], TALL, LETTER, box)])
        .split("\n")
        .find((line) => line.startsWith("Style:"))
    expect(style()).toContain(",140,140,518,")
    expect(style("#C2410C")).toContain("&H000C41C2")
    expect(readableOn("#C2410C")).toBe("#FFFFFF")
    expect(readableOn("#FDE047")).toBe("#000000")
  })
})

describe("the letter of the texts", () => {
  const dir = mkdtempSync(join(tmpdir(), "aivora-letter-"))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "marca.ttf")
  writeFileSync(
    file,
    ttfOf("Marca", 700, { a: 400, W: 900, ñ: 500, " ": 200, "★": 800, "🎉": 1000 }),
  )
  const ruler = rulerOf({ ...LETTER, file })

  it("is measured letter by letter, also out of the basic plane", () => {
    expect(ruler.width("aW ñ")).toBeCloseTo(2)
    expect(ruler.width("🎉")).toBeCloseTo(1)
    expect(ruler.draws("ñ")).toBe(true)
    expect(ruler.draws("z")).toBe(false)
  })

  it("loses only the emojis it cannot draw", () => {
    expect(drawable("aña ★ 🎉", ruler)).toEqual({ text: "aña ★ 🎉", lost: false })
    expect(drawable("a 👩\u200d🍳 1\ufe0f\u20e3 👍🏽 ¿z?", ruler)).toEqual({
      text: "a 1 ¿z?",
      lost: true,
    })
    expect(drawable("🇵🇪", ruler)).toEqual({ text: "", lost: true })
    expect(drawable("n\u0303", ruler)).toEqual({ text: "ñ", lost: false })
  })

  it("does not stop an edit when its file cannot be read", () => {
    const unknown = rulerOf({ ...LETTER, file: join(dir, "gone.ttf") })
    expect(unknown.draws("a")).toBe(false)
    expect(unknown.width("ab")).toBeGreaterThan(0)
  })
})

describe("the subtitles word by word", () => {
  const ruler: Ruler = { draws: () => true, width: (text) => text.length * 0.45 }
  const events = (words: readonly SpokenWord[], total = 60, size = TALL, color?: string) =>
    wordsLayer(wordCuesOf(words, size, ruler, total), size, LETTER, color).events
  const plain = (event: string) => event.split(",,0,0,0,,")[1]?.replace(/\{\\[^}]*\}/g, "")
  const marked = (event: string) => /\{\\rSaid[^}]*\}([^{]*)/.exec(event)?.[1]
  const times = (event: string) => event.split(",").slice(1, 3)

  it("show few words and mark each one while it is said, without moving the others", () => {
    const text = "Ven mañana a probar el pan de maíz recién hecho"
    const cues = wordCuesOf(said(text), TALL, ruler, 60)
    expect(
      cues
        .flatMap(({ lines }) => lines.flat())
        .map((word) => word.text)
        .join(" "),
    ).toBe(text)
    for (const { lines } of cues) {
      expect(lines.length).toBeLessThanOrEqual(2)
      expect(lines.flat().length).toBeLessThanOrEqual(3)
    }
    const drawn = events(said(text))
    expect(drawn.map(marked).join(" ")).toBe(text)
    const first = cues[0]?.lines.flat().length ?? 0
    expect(new Set(drawn.slice(0, first).map(plain)).size).toBe(1)
    for (const event of drawn) expect(new Set(event.match(/\\fs\d+/g)).size).toBe(1)
    for (const [at, event] of drawn.slice(1).entries()) {
      expect(times(event)[0]).toBe(times(drawn[at] as string)[1])
    }
  })

  it("follow the corrected words and the silences removed", () => {
    const known = transcript(said("ola mundo", 1, 1))
    const { lines } = corrected(known, [{ line: 1, text: "Hola mundo" }])
    const words = spokenIn([
      {
        from: 0,
        seconds: 5,
        cuts: [{ start: 0, end: 0.5 }],
        transcript: { language: "es", lines },
      },
    ])
    expect(events(words).map((event) => [marked(event), ...times(event)])).toEqual([
      ["Hola", "0:00:00.50", "0:00:01.50"],
      ["mundo", "0:00:01.50", "0:00:02.50"],
    ])
  })

  it("make a long word smaller, in the whole phrase, before it leaves the frame", () => {
    const [cue] = wordCuesOf(said("muy extraordinariamente bueno"), TALL, ruler, 60)
    expect(cue?.size).toBeLessThan(140)
    for (const line of cue?.lines ?? []) {
      const width = ruler.width(line.map(({ text }) => text).join(" "))
      expect(width * (cue?.size ?? 0)).toBeLessThanOrEqual(800)
    }
  })

  it("mark the word with a box that is always readable, and escape it", () => {
    const { styles } = wordsLayer([], TALL, LETTER, "#FDE047")
    expect(styles[0]).toMatch(/^Style: Words,Marca,140,&H00FFFFFF,.*,1,13,0,2,/)
    expect(styles[1]).toMatch(/^Style: Said,Marca,140,&H00000000,&H00000000,&H0047E0FD,.*,3,13,/)
    expect(wordsLayer([], TALL, LETTER).styles[1]).toContain("&H00000000,&H00000000,&H00FFFFFF")
    expect(events(said("{\\b0}"))[0]).toContain("\\{\\\u2060b0\\}")
  })
})
