import { AgentToolError } from "../agent-tools/agent-tool.ts"
import { NO_METADATA, WRITE } from "../library/media-converter.ts"
import { LONG_PAUSE, type SpokenWord, type Transcript } from "./speech.ts"
import {
  type Cut,
  EDIT_LIMITS,
  heardInput,
  QUIETEST,
  type StillPart,
  type VideoRange,
  without,
} from "./video-edit.ts"

export const RHYTHMS = {
  natural: { pause: LONG_PAUSE, after: 0.25, before: 0.2 },
  fast: { pause: 0.45, after: 0.15, before: 0.1 },
} as const

export type Rhythm = keyof typeof RHYTHMS

export const LEVELS_FILE = "levels.txt"
export const MOST_CUTS = 80

const WINDOWS_PER_SECOND = 50
const STEADY_WINDOWS = 10
const RARE_PART = 0.03
const SILENT = -120
const WIDEST_RANGE = 35
const NARROWEST_RANGE = 12
const OVER_NOISE = 0.3
const WORD_SECONDS = 0.3
const LETTER_SECONDS = 0.06
const PAUSE_REACH = 0.3
const DIP_REACH = 0.06
const SHORTEST_PAUSE = 0.12
const SHORTEST_KEPT = 0.06
const LEVEL = "lavfi.astats.Overall.RMS_level"
const LEVELS = [
  "aresample=48000:async=1:first_pts=0",
  "highpass=f=100",
  `asetnsamples=n=${48_000 / WINDOWS_PER_SECOND}:p=0`,
  "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level",
  `ametadata=mode=print:key=${LEVEL}:file=${LEVELS_FILE}`,
].join(",")

export interface Pauses {
  readonly voice: boolean
  readonly cuts: readonly Cut[]
}

interface Removed extends StillPart {
  readonly words: readonly SpokenWord[]
  readonly clear: boolean
}

interface QuietPart extends StillPart {
  readonly removed: readonly Removed[]
}

export const NO_VOICE: Pauses = { voice: false, cuts: [] }

export function levelsArgs(path: string, { from, seconds }: VideoRange): readonly string[] {
  return [
    ...[...WRITE, ...heardInput({ path, start: from, seconds }), "-map", "0:a:0", "-vn"],
    ...[...NO_METADATA, "-af", LEVELS, "-f", "null", "-"],
  ]
}

function levelsOf(report: string, seconds: number): readonly number[] {
  const heard = [...report.matchAll(/RMS_level=(\S+)/g)].map(([, level]) => Number(level))
  return Array.from({ length: Math.ceil(seconds * WINDOWS_PER_SECOND) }, (_, at) => {
    const level = heard[at] ?? SILENT
    return Number.isFinite(level) ? level : SILENT
  })
}

function quietLimit(levels: readonly number[], voice: number, rare: number): number {
  const steady = levels
    .slice(STEADY_WINDOWS - 1)
    .map((_level, at) => Math.max(...levels.slice(at, at + STEADY_WINDOWS)))
    .sort((one, other) => one - other)
  const noise = Math.max(steady[rare] ?? voice, voice - WIDEST_RANGE)
  const range = voice - noise
  return range < NARROWEST_RANGE ? SILENT : noise + range * OVER_NOISE
}

function quietParts(levels: readonly number[], limit: number, seconds: number) {
  const parts: StillPart[] = []
  let start: number | undefined
  for (const [at, level] of [...levels, Number.POSITIVE_INFINITY].entries()) {
    const time = Math.min(seconds, at / WINDOWS_PER_SECOND)
    if (level < limit) start ??= time
    else if (start !== undefined) {
      parts.push({ start, end: time })
      start = undefined
    }
  }
  return parts
}

function edgeOf(
  levels: readonly number[],
  pauses: readonly StillPart[],
  side: keyof StillPart,
  near: number,
  room: StillPart,
  center: number,
): { readonly at: number; readonly clear: boolean } {
  const edge = ({ start, end }: StillPart) => (side === "start" ? end : start)
  const away = (pause: StillPart) => {
    if (near >= pause.end) return near - pause.end
    return near >= pause.start ? 0 : edge(pause) - near
  }
  const [pause] = pauses
    .filter((one) => edge(one) >= room.start && edge(one) <= room.end && away(one) <= PAUSE_REACH)
    .sort((one, other) => away(one) - away(other))
  if (pause !== undefined) return { at: edge(pause), clear: true }
  const loudness = (window: number) =>
    Math.max(levels[window - 1] ?? SILENT, levels[window] ?? SILENT)
  const [dip] = [...levels.keys()]
    .filter((window) => {
      const at = window / WINDOWS_PER_SECOND
      const inside =
        side === "start" ? at > room.start && at < center : at > center && at < room.end
      return inside && Math.abs(at - near) <= DIP_REACH
    })
    .sort((one, other) => loudness(one) - loudness(other))
  return { at: dip === undefined ? near : dip / WINDOWS_PER_SECOND, clear: false }
}

function removedParts(
  words: readonly SpokenWord[],
  gone: ReadonlySet<SpokenWord>,
  levels: readonly number[],
  quiet: readonly StillPart[],
  { from, seconds }: VideoRange,
): readonly Removed[] {
  const pauses = quiet.filter(({ start, end }) => end - start >= SHORTEST_PAUSE)
  const opened = [...pauses, { start: 0, end: 0 }]
  const closed = [...pauses, { start: seconds, end: seconds }]
  const placed = (time: number) => Math.min(Math.max(time - from, 0), seconds)
  const middle = ({ start, end }: SpokenWord) => placed((start + end) / 2)
  const runs: { readonly first: number; readonly words: SpokenWord[] }[] = []
  for (const [at, word] of words.entries()) {
    if (!gone.has(word)) continue
    const last = runs.at(-1)
    if (last !== undefined && last.first + last.words.length === at) last.words.push(word)
    else runs.push({ first: at, words: [word] })
  }
  return runs.flatMap(({ first, words: run }) => {
    const [before, after] = [words[first - 1], words[first + run.length]]
    const [opening, closing] = [run[0], run.at(-1)]
    if (opening === undefined || closing === undefined) return []
    const start = placed(opening.start)
    const end = placed(closing.end)
    const center = (start + end) / 2
    const left = { start: before === undefined ? 0 : middle(before), end: placed(opening.end) }
    const starts = edgeOf(levels, opened, "start", start, left, center)
    const right = {
      start: Math.max(starts.at, placed(closing.start)),
      end: after === undefined ? seconds : middle(after),
    }
    const ends = edgeOf(levels, closed, "end", end, right, center)
    const part = { start: starts.at, end: ends.at }
    const heard = without([part], quiet)
    if (heard.every((sound) => sound.end - sound.start < SHORTEST_KEPT)) return []
    return [{ ...part, words: run, clear: starts.clear && ends.clear }]
  })
}

function joinedParts(
  quiet: readonly StillPart[],
  removed: readonly Removed[],
): readonly QuietPart[] {
  const parts: QuietPart[] = []
  const all = [
    ...quiet.map((part) => ({ ...part, removed: [] })),
    ...removed.map((part) => ({ start: part.start, end: part.end, removed: [part] })),
  ]
  for (const part of all.sort((one, other) => one.start - other.start)) {
    const last = parts.at(-1)
    if (
      last === undefined ||
      last.removed.length + part.removed.length === 0 ||
      part.start - last.end >= SHORTEST_KEPT
    ) {
      parts.push(part)
      continue
    }
    parts[parts.length - 1] = {
      start: last.start,
      end: Math.max(last.end, part.end),
      removed: [...last.removed, ...part.removed],
    }
  }
  return parts
}

function cutOf(
  { start, end, removed }: QuietPart,
  seconds: number,
  rhythm: Rhythm | undefined,
): Cut {
  const { pause, after, before } = RHYTHMS[rhythm ?? "natural"]
  const from = removed[0]?.start ?? end
  const until = removed.at(-1)?.end ?? start
  const [left, right] = [from - start, end - until]
  const whole = rhythm !== undefined
  const keepLeft = whole || left < right ? after : Math.max(after, left - before)
  const keepRight = whole || right <= left ? before : Math.max(before, right - after)
  const edges = {
    start: start === 0 && (whole || left < pause) ? 0 : Math.min(start + keepLeft, from),
    end: end === seconds && (whole || right < pause) ? seconds : Math.max(end - keepRight, until),
  }
  if (removed.length === 0) return edges
  return {
    start: edges.start < SHORTEST_KEPT ? 0 : edges.start,
    end: seconds - edges.end < SHORTEST_KEPT ? seconds : edges.end,
    words: removed.flatMap(({ words }) => words),
    unclear: removed.flatMap(({ words, clear }) => (clear ? [] : words)),
  }
}

export function pausesIn(
  report: string,
  range: VideoRange,
  rhythm: Rhythm | undefined,
  transcript: Transcript | undefined,
  gone: ReadonlySet<SpokenWord> = new Set(),
): Pauses {
  const { from, seconds } = range
  const spoken = transcript?.lines
    .flat()
    .filter(({ start, end }) => end > from && start < from + seconds)
  if (spoken?.length === 0) return NO_VOICE
  const levels = levelsOf(report, seconds)
  const rare = Math.floor(Math.min(WINDOWS_PER_SECOND, levels.length * RARE_PART))
  const voice = levels.toSorted((one, other) => other - one)[rare] ?? SILENT
  if (voice <= QUIETEST) return NO_VOICE
  const limit = quietLimit(levels, voice, rare)
  const sounding = levels.filter((level) => level >= limit).length
  if (sounding < EDIT_LIMITS.minSeconds * WINDOWS_PER_SECOND) return NO_VOICE
  const words = (spoken ?? []).filter(({ text }) => text !== "")
  const silent = quietParts(levels, limit, seconds)
  const removed = removedParts(words, gone, levels, silent, range)
  const cut = new Set(removed.flatMap((part) => part.words))
  const kept = words
    .filter((word) => !cut.has(word))
    .map(({ text, start, end }) => ({
      start: start - from,
      end: Math.min(end, start + WORD_SECONDS + text.length * LETTER_SECONDS) - from,
    }))
  const quiet = without(silent, without(kept, removed))
  return {
    voice: true,
    cuts: joinedParts(quiet, removed)
      .filter(
        ({ start, end, removed: inside }) =>
          inside.length > 0 || (rhythm !== undefined && end - start >= RHYTHMS[rhythm].pause),
      )
      .map((part) => cutOf(part, seconds, rhythm)),
  }
}

export function longestCuts(clips: readonly (readonly Cut[])[]): readonly (readonly Cut[])[] {
  const length = ({ start, end }: StillPart) => end - start
  const asked = ({ words }: Cut) => (words === undefined ? 0 : 1)
  const all = clips.flat()
  const wanted = all.filter((cut) => asked(cut) === 1).length
  if (wanted > MOST_CUTS) {
    throw new AgentToolError(
      "malformed_request",
      `Se pueden hacer hasta ${MOST_CUTS} cortes en una edición y esas palabras piden ${wanted}. Quita menos o edita el vídeo en dos partes.`,
      "removeWords",
    )
  }
  const chosen = new Set(
    all
      .sort((one, other) => asked(other) - asked(one) || length(other) - length(one))
      .slice(0, MOST_CUTS),
  )
  return clips.map((cuts) => cuts.filter((cut) => chosen.has(cut)))
}
