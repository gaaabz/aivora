import { TRANSCRIBE_VIDEO_TOOL } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import { endsSentence, plainText, type SpokenWord, type Transcript, textOf } from "./speech.ts"

export interface AskedWords {
  readonly videoId?: string | undefined
  readonly line: number
  readonly text: string
  readonly nth?: number | undefined
}

export interface NamedWords {
  readonly text: string
  readonly words: readonly SpokenWord[]
  readonly guessed: boolean
}

function bare(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
}

function refuse(message: string, field: string): AgentToolError {
  return new AgentToolError("malformed_request", message, field)
}

export function namedWords(
  { lines }: Transcript,
  { line: number, text, nth }: AskedWords,
  field: string,
): NamedWords {
  const line = lines[number - 1]
  if (line === undefined) {
    throw refuse(`La línea ${number} no existe: la transcripción tiene ${lines.length}.`, field)
  }
  const wanted = plainText(text).split(" ").map(bare).filter(Boolean)
  const spoken = line
    .map((word, at) => ({ at, word: bare(word.text) }))
    .filter(({ word }) => word !== "")
  const found = spoken.flatMap((_word, from) =>
    wanted.length > 0 && wanted.every((word, at) => spoken[from + at]?.word === word) ? [from] : [],
  )
  if (found.length === 0) {
    throw refuse(
      `«${text}» no está en la línea ${number}, que ahora dice: «${textOf(line)}».`,
      field,
    )
  }
  const from = nth === undefined && found.length === 1 ? found[0] : found[(nth ?? 0) - 1]
  if (from === undefined) {
    throw refuse(
      `«${text}» sale ${found.length} ${found.length === 1 ? "vez" : "veces"} en la línea ${number}. Di cuál con nth, de 1 a ${found.length}.`,
      field,
    )
  }
  const first = spoken[from]?.at ?? 0
  const last = (spoken[from + wanted.length]?.at ?? line.length) - 1
  const words = line.slice(first, last + 1)
  return {
    text: textOf(words),
    words,
    guessed:
      (first > 0 && line[first]?.guessed === true) ||
      (last < line.length - 1 && line[last]?.guessed === true),
  }
}

export function namedInClips(
  videoIds: readonly string[],
  transcripts: readonly (Transcript | undefined)[],
  asked: readonly AskedWords[],
): readonly (readonly NamedWords[])[] {
  for (const [at, { videoId }] of asked.entries()) {
    if (videoId === undefined ? new Set(videoIds).size > 1 : !videoIds.includes(videoId)) {
      throw refuse(
        "Di en videoId de cuál de los vídeos de clips son.",
        `removeWords[${at}].videoId`,
      )
    }
  }
  return videoIds.map((id, clip) =>
    asked.flatMap((words, at) => {
      if ((words.videoId ?? id) !== id) return []
      const transcript = transcripts[clip]
      if (transcript === undefined) {
        throw new AgentToolError(
          "not_transcribed",
          `Falta escuchar este vídeo con ${TRANSCRIBE_VIDEO_TOOL} antes de quitarle palabras.`,
          `removeWords[${at}]`,
        )
      }
      return [namedWords(transcript, words, `removeWords[${at}]`)]
    }),
  )
}

function closed(before: SpokenWord, run: string): SpokenWord {
  const [mark] = /(?<!\.)[.!?](?=["»”)]?$)/.exec(run) ?? []
  if (mark === undefined || endsSentence(before)) return before
  const end = mark !== "." && /[¿¡]/.test(run) ? "." : mark
  return { ...before, text: before.text.replace(/[,;:]?$/, end) }
}

function opened(before: SpokenWord | undefined, run: string, word: SpokenWord): SpokenWord {
  const [mark = ""] = /[¿¡](?![^¿¡]*[?!])/.exec(run) ?? []
  const starts = /\p{Lu}/u.test(run) && (before === undefined || endsSentence(before))
  const text = starts ? word.text.replace(/\p{L}/u, (letter) => letter.toUpperCase()) : word.text
  return { ...word, text: mark + text }
}

export function withoutWords(transcript: Transcript, gone: readonly SpokenWord[]): Transcript {
  if (gone.length === 0) return transcript
  const removed = new Set(gone)
  const kept: SpokenWord[] = []
  let run: SpokenWord[] = []
  const join = (word?: SpokenWord) => {
    const before = kept.pop()
    const after = before && closed(before, textOf(run))
    if (after !== undefined) kept.push(after)
    if (word !== undefined) kept.push(opened(after, textOf(run), word))
    run = []
  }
  for (const word of transcript.lines.flat().filter(({ text }) => text !== "")) {
    if (removed.has(word)) run.push(word)
    else if (run.length > 0) join(word)
    else kept.push(word)
  }
  if (run.length > 0) join()
  return { ...transcript, lines: [kept] }
}
