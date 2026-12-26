import { describe, expect, it } from "vitest"

import {
  levelsArgs,
  longestCuts,
  MOST_CUTS,
  pausesIn,
  type Rhythm,
} from "../src/videos/silences.ts"
import type { SpokenWord } from "../src/videos/speech.ts"
import { levelsReport } from "./lib/levels.ts"

const RANGE = { from: 0, seconds: 10 }
const TALK = [
  [1, 3],
  [3.6, 5],
  [7, 9],
] as const
const said = (...words: readonly SpokenWord[]) => ({ language: "es", lines: [words] })
const cutsOf = (
  report: string,
  rhythm: Rhythm = "fast",
  transcript?: Parameters<typeof pausesIn>[3],
) =>
  pausesIn(report, RANGE, rhythm, transcript).cuts.map(({ start, end }) => [
    Number(start.toFixed(2)),
    Number(end.toFixed(2)),
  ])

describe("the removed words of a spoken video", () => {
  const BETWEEN = levelsReport(10, [
    [1, 3],
    [3.4, 3.7],
    [4.1, 6],
    [8, 9],
  ])
  const words: readonly SpokenWord[] = [
    { text: "hola", start: 1, end: 3 },
    { text: "eh,", start: 3.3, end: 4 },
    { text: "quiero", start: 4.1, end: 6 },
    { text: "pan", start: 8, end: 9 },
  ]
  const cut = (
    report: string,
    spoken: readonly SpokenWord[],
    gone: readonly number[],
    rhythm?: Rhythm,
    range = RANGE,
  ) =>
    pausesIn(
      report,
      range,
      rhythm,
      said(...spoken),
      new Set(gone.flatMap((at) => spoken[at] ?? [])),
    ).cuts.map(({ start, end, words: removed = [], unclear = [] }) => [
      Number(start.toFixed(2)),
      Number(end.toFixed(2)),
      removed.map(({ text }) => text).join(" "),
      unclear.length,
    ])

  it("take one of the two pauses with them and never the voice at their sides", () => {
    expect(cut(BETWEEN, words, [1])).toEqual([[3.25, 3.9, "eh,", 0]])
    const later = words.map((word) => ({ ...word, start: word.start + 20, end: word.end + 20 }))
    expect(cut(BETWEEN, later, [1], undefined, { from: 20, seconds: 10 })).toEqual([
      [3.25, 3.9, "eh,", 0],
    ])
  })

  it("join the pauses that are removed too", () => {
    expect(cut(BETWEEN, words, [1], "fast")).toEqual([
      [0, 0.9, "", 0],
      [3.15, 4, "eh,", 0],
      [6.15, 7.9, "", 0],
      [9.15, 10, "", 0],
    ])
  })

  it("leave a long pause that nobody asked to remove", () => {
    const report = levelsReport(10, [
      [3, 3.3],
      [3.6, 9.8],
    ])
    const spoken = [
      { text: "Eh,", start: 3, end: 3.4 },
      { text: "hola", start: 3.6, end: 9.8 },
    ]
    expect(cut(report, spoken, [0])).toEqual([[2.8, 3.4, "Eh,", 0]])
    expect(cut(report, spoken, [0], "fast")).toEqual([[0, 3.5, "Eh,", 0]])
  })

  it("make one cut of a phrase said twice", () => {
    const report = levelsReport(10, [
      [1, 2.4],
      [3, 6],
    ])
    const spoken = [
      { text: "hoy", start: 1, end: 1.4 },
      { text: "vamos", start: 1.4, end: 2.9 },
      { text: "hoy", start: 3, end: 3.4 },
      { text: "vamos", start: 3.4, end: 4 },
    ]
    expect(cut(report, spoken, [0, 1])).toEqual([[0.8, 2.8, "hoy vamos", 0]])
  })

  it("are cut at the lowest point, with a warning, when they touch another word", () => {
    const report = levelsReport(10, [
      [1, 4],
      [4, 4.04, -34],
      [4.04, 4.3],
      [4.3, 4.34, -34],
      [4.34, 9],
    ])
    const spoken = [
      { text: "pan", start: 1, end: 4.05 },
      { text: "eh", start: 4.05, end: 4.28 },
      { text: "recién", start: 4.28, end: 5 },
    ]
    expect(cut(report, spoken, [1])).toEqual([[4.02, 4.32, "eh", 1]])
  })

  it("are left when the sound has nothing at their second", () => {
    const spoken = [
      { text: "hola", start: 1, end: 3 },
      { text: "eh", start: 6.6, end: 7 },
      { text: "pan", start: 8, end: 9 },
    ]
    expect(cut(BETWEEN, spoken, [1])).toEqual([])
    expect(cut(levelsReport(10, [], -90), words, [1])).toEqual([])
  })

  it("go before the pauses in the limit of cuts, and are refused when they are too many", () => {
    const pauses = Array.from({ length: MOST_CUTS }, (_, at) => ({
      start: at * 5,
      end: at * 5 + 2,
    }))
    const short = { start: 500, end: 500.2, words: [] }
    const [kept] = longestCuts([[...pauses, short]])
    expect(kept).toHaveLength(MOST_CUTS)
    expect(kept?.at(-1)).toBe(short)
    const asked = [...pauses, short].map((one) => ({ ...one, words: [] }))
    expect(() => longestCuts([asked])).toThrow(`piden ${MOST_CUTS + 1}`)
  })
})

describe("the pauses of a spoken video", () => {
  it("are measured on the sound of the asked part only", () => {
    const line = levelsArgs("in.mp4", { from: 2, seconds: 5 }).join(" ")
    expect(line).toContain("-ss 2 -t 5")
    expect(line).toContain("-map 0:a:0 -vn")
    expect(line).toContain("RMS_level:file=levels.txt")
    expect(line.endsWith("-f null -")).toBe(true)
  })

  it("leave a margin around each phrase, and only the fast rhythm takes the short ones", () => {
    const report = levelsReport(10, TALK)
    expect(cutsOf(report, "natural")).toEqual([
      [0, 0.8],
      [5.25, 6.8],
      [9.25, 10],
    ])
    expect(cutsOf(report, "fast")).toEqual([
      [0, 0.9],
      [3.15, 3.5],
      [5.15, 6.9],
      [9.15, 10],
    ])
  })

  it("are found with little or much noise, and never guessed when it covers the voice", () => {
    for (const noise of [-90, -55, -36]) {
      expect(cutsOf(levelsReport(10, TALK, noise)), String(noise)).toHaveLength(4)
    }
    const covered = pausesIn(levelsReport(10, TALK, -28), RANGE, "fast", undefined)
    expect(covered).toEqual({ voice: true, cuts: [] })
  })

  it("do not include someone who speaks much lower", () => {
    const report = levelsReport(10, [
      [1, 3],
      [3.6, 5, -36],
      [7, 9],
    ])
    expect(cutsOf(report)).toEqual(cutsOf(levelsReport(10, TALK)))
  })

  it("never take a word of the transcript, but do take the silence stretched into it", () => {
    const report = levelsReport(10, TALK)
    const quiet = said({ text: "bueno", start: 5.8, end: 6.2 })
    expect(cutsOf(report, "fast", quiet)).toEqual([
      [0, 0.9],
      [3.15, 3.5],
      [5.15, 5.7],
      [6.35, 6.9],
      [9.15, 10],
    ])
    const stretched = said({ text: "hoy", start: 4.8, end: 5.8 })
    expect(cutsOf(report, "fast", stretched)[2]).toEqual([5.43, 6.9])
    const removed = said({ text: "", start: 5, end: 7 })
    expect(cutsOf(report, "fast", removed)).toEqual(cutsOf(report))
  })

  it("follow the seconds of the part when the clip begins later", () => {
    const words = said({ text: "bueno", start: 25.8, end: 26.2 })
    const { cuts } = pausesIn(levelsReport(10, TALK), { from: 20, seconds: 10 }, "fast", words)
    expect(cuts).toHaveLength(5)
  })

  it("leave whole a video in which nobody speaks", () => {
    const whole = { voice: false, cuts: [] }
    const talk = levelsReport(10, TALK)
    expect(pausesIn(levelsReport(10, [], -90), RANGE, "fast", undefined)).toEqual(whole)
    expect(pausesIn("", RANGE, "fast", undefined)).toEqual(whole)
    expect(pausesIn(levelsReport(10, [[4, 4.4]]), RANGE, "fast", undefined)).toEqual(whole)
    expect(pausesIn(talk, RANGE, "fast", { language: "es", lines: [] })).toEqual(whole)
    const later = said({ text: "hola", start: 30, end: 30.4 })
    expect(pausesIn(talk, RANGE, "fast", later)).toEqual(whole)
  })

  it("take the sound that is missing at the end as silence", () => {
    expect(cutsOf(levelsReport(5, [[1, 5]])).at(-1)).toEqual([5.15, 10])
  })

  it("keep only the longest cuts when there are too many, in their order", () => {
    const cuts = Array.from({ length: MOST_CUTS }, (_, at) => ({ start: at * 5, end: at * 5 + 2 }))
    const short = { start: 0, end: 0.3 }
    const long = { start: 10, end: 13 }
    const [one, other] = longestCuts([cuts, [short, long]])
    expect(one).toEqual(cuts.slice(0, -1))
    expect(other).toEqual([long])
    expect(longestCuts([[short], [long]])).toEqual([[short], [long]])
  })
})
