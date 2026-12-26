import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { writeRecord } from "../src/database.ts"
import { namedInClips, namedWords, withoutWords } from "../src/videos/cut-words.ts"
import {
  corrected,
  readTranscript,
  type Transcript,
  textOf,
  transcriptKey,
  writeTranscript,
} from "../src/videos/speech.ts"
import { spokenIn } from "../src/videos/subtitles.ts"
import { removeData } from "./lib/database.ts"

const said = (...lines: readonly string[]): Transcript => {
  let at = 0
  return {
    language: "es",
    lines: lines.map((line) =>
      line.split(" ").map((text) => {
        at += 1
        return { text, start: at, end: at + 0.5 }
      }),
    ),
  }
}

describe("the words named to be removed", () => {
  const known = said("Es que, eh… que no es él que", "Hoy vamos a abrir")
  const named = (line: number, text: string, nth?: number) =>
    namedWords(known, { line, text, nth }, "removeWords[0]")

  it("are found without their marks or capitals, but never with another accent", () => {
    expect(named(1, "eh")).toMatchObject({ text: "eh…", words: [{ start: 3 }] })
    expect(named(1, "NO ES").words.map(({ text }) => text)).toEqual(["no", "es"])
    expect(named(2, "hoy vamos a").words).toHaveLength(3)
    expect(() => named(1, "el")).toThrow("no está en la línea 1, que ahora dice: «Es que, eh…")
  })

  it("need their place when the line repeats them", () => {
    expect(named(1, "que", 2).words).toMatchObject([{ start: 4 }])
    for (const nth of [undefined, 0, 4]) {
      expect(() => named(1, "que", nth)).toThrow("sale 3 veces en la línea 1")
    }
  })

  it("are refused when the line or the words are not in the transcript", () => {
    expect(() => named(3, "eh")).toThrow("La línea 3 no existe: la transcripción tiene 2.")
    for (const text of ["este", "!!", ""]) expect(() => named(1, text)).toThrow("no está")
    const { lines } = corrected(known, [{ line: 2, text: "" }])
    expect(() => namedWords({ language: "es", lines }, { line: 2, text: "hoy" }, "x")).toThrow(
      "que ahora dice: «»",
    )
  })

  it("belong to every clip of their video, and say which one when there are several", () => {
    const words = [{ line: 1, text: "eh" }]
    const both = namedInClips(["a", "a"], [known, known], words)
    expect(both.map((clip) => clip.length)).toEqual([1, 1])
    expect(() => namedInClips(["a", "b"], [known, known], words)).toThrow("videoId")
    expect(() => namedInClips(["a"], [known], [{ line: 1, text: "eh", videoId: "b" }])).toThrow(
      "videoId",
    )
    const own = [{ line: 1, text: "eh", videoId: "a" }]
    const one = namedInClips(["a", "b"], [known, undefined], own)
    expect(one.map((clip) => clip.length)).toEqual([1, 0])
    expect(() => namedInClips(["a"], [undefined], words)).toThrow("transcribe_video")
  })
})

describe("words whose seconds are a guess", () => {
  const line = "Hola Nyan du abre hoy"
  const guessed = (transcript: Transcript, text: string) =>
    namedWords(transcript, { line: 1, text }, "x").guessed

  it("are known after the line got another number of words, but its two ends are sure", () => {
    const once = corrected(said(line), [{ line: 1, text: "Eh, hola Ñandú abre" }])
    const twice = corrected(once, [{ line: 1, text: "Eh, hola Ñandúes abre" }])
    for (const transcript of [once, twice]) {
      expect(guessed(transcript, "eh")).toBe(true)
      expect(guessed(transcript, textOf(transcript.lines[0] ?? []))).toBe(false)
    }
    const same = corrected(said(line), [{ line: 1, text: "Hola Ñan dú abre hoy" }])
    expect(guessed(same, "dú")).toBe(false)
  })

  it("are kept and recognised in the texts saved before", () => {
    const dir = mkdtempSync(join(tmpdir(), "aivora-guessed-"))
    try {
      const fixed = corrected(said(line), [{ line: 1, text: "Hola Ñandú abre hoy" }])
      expect(writeTranscript(dir, "sol", "v1", fixed)).toBe(true)
      expect(readTranscript(dir, "sol", "v1")).toEqual(fixed)
      const before = fixed.lines.map((words) =>
        words.map(({ text, start, end }) => ({ text, start, end })),
      )
      const old = JSON.stringify({ version: 1, language: "es", lines: before })
      writeRecord(dir, transcriptKey("sol", "v1"), old)
      expect(guessed(readTranscript(dir, "sol", "v1") as Transcript, "abre")).toBe(true)
      writeTranscript(dir, "sol", "v1", said(line))
      expect(readTranscript(dir, "sol", "v1")).toEqual(said(line))
    } finally {
      removeData(dir)
    }
  })
})

describe("the subtitles without the removed words", () => {
  const without = (line: string, ...gone: readonly number[]) => {
    const transcript = said(line)
    const words = gone.flatMap((at) => transcript.lines[0]?.[at] ?? [])
    return textOf(withoutWords(transcript, words).lines.flat())
  }

  it.each([
    ["Hola eh... quiero pan", [1], "Hola quiero pan"],
    ["Eh, hoy vamos.", [0], "Hoy vamos."],
    ["Hoy vamos a... hoy vamos a abrir.", [0, 1, 2], "Hoy vamos a abrir."],
    ["Vamos hoy, eh. Mañana no.", [2], "Vamos hoy. Mañana no."],
    ["Quiero, eh. Digo, compro pan.", [1, 2], "Quiero, compro pan."],
    ["¿Qué, qué hora es?", [0], "¿Qué hora es?"],
    ["¿Vienes hoy, eh? Sí.", [2], "¿Vienes hoy? Sí."],
    ["Vienes, ¿no? Te espero.", [1], "Vienes. Te espero."],
  ])("read well after the cut: %s", (line, gone, left) => {
    expect(without(line, ...gone)).toBe(left)
  })

  it("lose the word instead of squeezing it, and do not change without removed words", () => {
    const transcript = said("Hola eh quiero")
    expect(withoutWords(transcript, [])).toBe(transcript)
    const gone = transcript.lines[0]?.slice(1, 2) ?? []
    const cuts = [{ start: 1.8, end: 2.8 }]
    const words = spokenIn([
      { from: 0, seconds: 5, cuts, transcript: withoutWords(transcript, gone) },
    ])
    expect(words.map(({ text, start }) => [text, Number(start.toFixed(2))])).toEqual([
      ["Hola", 1],
      ["quiero", 2],
    ])
  })
})
