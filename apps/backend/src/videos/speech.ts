import { relative } from "node:path"
import { CLIENT_LIMITS, mediaPath } from "@aivora/contracts"
import { type Fields, isFields } from "../agent-tools/agent-tool.ts"
import { readRecord, writeRecord } from "../database.ts"
import type { SpeechTools } from "./video-suite.ts"

export const SPEECH_LANGUAGES = ["auto", "es", "en", "pt", "fr", "it"] as const

export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number]

export const HEARD_FILE = "audio.wav"
export const SPEECH_FILE = "speech.json"
export const ARGS_FILE = "listen.txt"
export const LONG_PAUSE = 0.8

const THREADS = "4"
const LONGEST_WORD = 1
const LINE_LENGTH = 90
const SURE = 0.6
const SAME_PACE = 1e-6

export interface SpokenWord {
  readonly text: string
  readonly start: number
  readonly end: number
  readonly unsure?: boolean
  readonly guessed?: boolean
}

export type SpokenLine = readonly SpokenWord[]

export interface Transcript {
  readonly language: string
  readonly lines: readonly SpokenLine[]
}

export interface Correction {
  readonly line: number
  readonly text: string
}

export function transcriptKey(clientId: string, id: string): string {
  return mediaPath({ clientId, id, mime: "video/mp4" }).replace(/\.mp4$/, ".speech.json")
}

export function listenArgs(
  { model, detector }: SpeechTools,
  folder: string,
  language: SpeechLanguage,
  clientName = "",
): readonly string[] {
  const hint = plainText(clientName).slice(0, CLIENT_LIMITS.nameLength)
  return [
    ...["-m", relative(folder, model), "--vad", "-vm", relative(folder, detector)],
    ...["-f", HEARD_FILE, "-l", language, "-t", THREADS, "-ng", "-pp", "-sns"],
    ...["-ml", "1", "-sow", "-ojf", "-of", SPEECH_FILE.replace(/\.json$/, "")],
    ...(hint === "" ? [] : ["--prompt", hint]),
  ]
}

function fieldsIn(value: unknown): readonly Fields[] {
  return Array.isArray(value) ? value.filter(isFields) : []
}

export function plainText(text: string): string {
  return text
    .replace(/[^\P{C}\u200d]|\s/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim()
}

export function endsSentence({ text }: SpokenWord): boolean {
  return /[.!?…]["»”)]?$/.test(text)
}

function hasLetters({ text }: SpokenWord): boolean {
  return /[\p{L}\p{N}]/u.test(text)
}

export function textOf(line: readonly Pick<SpokenWord, "text">[]): string {
  return line.map(({ text }) => text).join(" ")
}

function heardWords(report: unknown): readonly SpokenWord[] {
  const words: SpokenWord[] = []
  for (const { text, offsets, tokens } of fieldsIn(isFields(report) ? report.transcription : [])) {
    const { from, to } = isFields(offsets) ? offsets : {}
    const start = Number(from) / 1000
    const end = Number(to) / 1000
    if (typeof text !== "string" || plainText(text) === "" || !(end >= start)) continue
    const unsure = fieldsIn(tokens).some(
      ({ text: part, p }) => !String(part).startsWith("[_") && Number(p) < SURE,
    )
    const last = words.at(-1)
    if (last !== undefined && !text.startsWith(" ")) {
      const joined = { ...last, text: last.text + plainText(text), end }
      words[words.length - 1] = unsure ? { ...joined, unsure } : joined
      continue
    }
    const word = { text: plainText(text), start, end: Math.min(end, start + LONGEST_WORD) }
    words.push(unsure ? { ...word, unsure } : word)
  }
  return words
}

export function groupWords(
  words: readonly SpokenWord[],
  maxLength = Number.POSITIVE_INFINITY,
): readonly SpokenLine[] {
  const lines: SpokenWord[][] = []
  for (const word of words) {
    const line = lines.at(-1)
    const last = line?.findLast(hasLetters)
    if (line !== undefined && !hasLetters(word)) line.push(word)
    else if (
      line === undefined ||
      last === undefined ||
      endsSentence(last) ||
      word.start - last.end >= LONG_PAUSE ||
      textOf(line).length + word.text.length >= maxLength
    ) {
      lines.push([word])
    } else line.push(word)
  }
  return lines
}

export function transcriptOf(report: unknown): Transcript {
  const result = isFields(report) && isFields(report.result) ? report.result : {}
  return {
    language: typeof result.language === "string" ? result.language : "",
    lines: groupWords(heardWords(report), LINE_LENGTH),
  }
}

function retimed(line: SpokenLine, text: string): SpokenLine {
  const words = plainText(text).split(" ").filter(Boolean)
  if (words.length === 0) {
    return [{ text: "", start: line[0]?.start ?? 0, end: line.at(-1)?.end ?? 0 }]
  }
  if (words.length === line.length) {
    return line.map(({ start, end, guessed }, at) => ({
      ...{ text: words[at] ?? "", start, end },
      ...(guessed === true ? { guessed } : {}),
    }))
  }
  const start = line[0]?.start ?? 0
  const length = (line.at(-1)?.end ?? start) - start
  const total = words.reduce((sum, word) => sum + word.length, 0)
  let before = 0
  return words.map((word) => {
    const from = start + (length * before) / total
    before += word.length
    return { text: word, start: from, end: start + (length * before) / total, guessed: true }
  })
}

export function corrected(transcript: Transcript, corrections: readonly Correction[]): Transcript {
  const changes = new Map(corrections.map(({ line, text }) => [line, text]))
  return {
    ...transcript,
    lines: transcript.lines.map((line, at) => {
      const text = changes.get(at + 1)
      return text === undefined ? line : retimed(line, text)
    }),
  }
}

function storedWord({ text, start, end, unsure, guessed }: Fields): readonly SpokenWord[] {
  if (typeof text !== "string" || typeof start !== "number" || typeof end !== "number") return []
  return [
    {
      ...{ text: plainText(text), start, end },
      ...(unsure === true ? { unsure } : {}),
      ...(guessed === true ? { guessed } : {}),
    },
  ]
}

function spreadByLetters(line: SpokenLine): boolean {
  const pace = ({ text, start, end }: SpokenWord) => (end - start) / text.length
  const [first] = line
  return (
    first !== undefined &&
    line.length > 2 &&
    line.every((word) => Math.abs(pace(word) - pace(first)) < SAME_PACE)
  )
}

function storedLine(line: unknown): SpokenLine {
  const words = fieldsIn(line).flatMap(storedWord)
  return spreadByLetters(words) ? words.map((word) => ({ ...word, guessed: true })) : words
}

export function readTranscript(root: string, clientId: string, id: string): Transcript | undefined {
  const { version, language, lines } = readRecord(root, transcriptKey(clientId, id)) ?? {}
  if (version !== 1 || !Array.isArray(lines)) return undefined
  return {
    language: String(language),
    lines: lines.map(storedLine),
  }
}

export function writeTranscript(
  root: string,
  clientId: string,
  id: string,
  transcript: Transcript,
): boolean {
  return writeRecord(
    root,
    transcriptKey(clientId, id),
    JSON.stringify({ version: 1, ...transcript }),
  )
}
