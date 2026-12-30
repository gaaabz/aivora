import { LIBRARY_LIMITS, type PieceMediaFile, VIDEO_SIZE } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import type { PixelSize } from "../images/png.ts"
import {
  AUDIO_KBPS,
  audioInput,
  encodeArgs,
  MAX_VIDEO_KBPS,
  MAX_VIDEO_SECONDS,
  NO_METADATA,
  type VideoSource,
  videoInput,
  WRITE,
} from "../library/media-converter.ts"
import type { PlacedClip } from "./composition.ts"
import type { SpokenWord } from "./speech.ts"
import { FONTS_FOLDER, SUBTITLES_FILE } from "./subtitles.ts"
import {
  approach,
  boxOf,
  focusIn,
  type Placed,
  type Point,
  placedUntil,
  type ShotInput,
  type Transition,
  type Zoom,
} from "./video-moves.ts"

export const VIDEO_SHAPES = {
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
} as const

export type VideoShape = keyof typeof VIDEO_SHAPES

export const EDIT_LIMITS = { clips: 10, minSeconds: 0.5, megabyte: 1_000_000 } as const

const SHOWN_SIDE = 1920
const MAX_FPS = 60
const SMALLEST_SIDE = 360
const GOOD_SIDE = 480
const BITS_PER_PIXEL = 0.04
const LOW_AUDIO_KBPS = 96
const LOW_TOTAL_KBPS = 1000
const CONTAINER_KBPS = 10
const USABLE_PART = 0.97
const SHEET_SIDE = 3
const SHEET_FRAMES = SHEET_SIDE * SHEET_SIDE
const SHEET_CELL = 480
const BLUR_PART = 16
const SUM_LENGTH = 20
const BT709 =
  "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,sidedata=mode=delete"
const SUBTITLES = `ass=filename=${SUBTITLES_FILE}:fontsdir=${FONTS_FOLDER}`
const SPOKEN_LEVEL = "loudnorm=I=-14:TP=-1.5:LRA=11"
const MUSIC_LEVEL = "loudnorm=I=-16:TP=-1.5:LRA=11"
const DUCK = "sidechaincompress=threshold=0.015:ratio=20:attack=60:release=900"
const SOUND = "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"

const TRANSITION_SECONDS = 0.4
const TRANSITION_ZOOM = 1.4
const PHOTO_ZOOM = 1.1
const SPARE_MARGIN = 1.02

export const GRAPH_FILE = "graph.txt"

export const SOUNDS = ["keep", "even", "mute"] as const

export const MUSIC_VOLUMES = { low: -16, medium: -9, high: 0 } as const

export type MusicVolume = keyof typeof MUSIC_VOLUMES

export interface MusicTrack {
  readonly path: string
  readonly start: number
  readonly volume: MusicVolume
}

export interface VideoClip {
  readonly start?: number | undefined
  readonly end?: number | undefined
  readonly focusX: number
  readonly focusY: number
  readonly transition?: Transition | undefined
}

export interface VideoChanges {
  readonly shape?: VideoShape | undefined
  readonly fit: string
  readonly maxMegabytes?: number | undefined
  readonly sound?: (typeof SOUNDS)[number]
  readonly zooms?: readonly Zoom[] | undefined
}

export interface ClipInput extends VideoClip {
  readonly video: PieceMediaFile
  readonly path: string
  readonly source: VideoSource
  readonly cuts?: readonly Cut[] | undefined
}

export interface Cut extends StillPart {
  readonly words?: readonly SpokenWord[]
  readonly unclear?: readonly SpokenWord[]
}

export interface VideoRange {
  readonly from: number
  readonly seconds: number
}

export interface PlacedMoves {
  readonly zooms: Placed & { readonly enlarged: readonly number[] }
  readonly shots: Placed
}

export interface EditPlan {
  readonly args: readonly string[]
  readonly graph: string | undefined
  readonly moves: PlacedMoves
  readonly seconds: number
  readonly maxBytes: number
  readonly size: PixelSize
  readonly ranges: readonly (VideoRange & { readonly cuts: readonly Cut[] })[]
}

function refuse(message: string, field: string): AgentToolError {
  return new AgentToolError("malformed_request", message, field)
}

function rounded(seconds: number): number {
  return Math.round(seconds * 10) / 10
}

function shown(value: number): string {
  return value.toLocaleString("es")
}

function even(side: number): number {
  return Math.max(2, 2 * Math.round(side / 2))
}

function resized({ width, height }: PixelSize, scale: number): PixelSize {
  return { width: even(width * scale), height: even(height * scale) }
}

function rangeOf(total: number, start = 0, end = total, field = "clips"): VideoRange {
  const until = Math.min(end, total)
  if (start < 0 || until - start < EDIT_LIMITS.minSeconds) {
    throw refuse(
      `El inicio y el fin deben estar dentro del vídeo, que dura ${shown(rounded(total))} s, y dejar al menos ${shown(EDIT_LIMITS.minSeconds)} s.`,
      field,
    )
  }
  return { from: start, seconds: until - start }
}

export function askedRange({ source, start, end }: ClipInput, at: number): VideoRange {
  return rangeOf(source.seconds, start, end, `clips[${at}]`)
}

function fpsOf({ rate }: VideoSource): number {
  const [frames = 30, seconds = 1] = rate.split("/").map(Number)
  return frames / seconds
}

function neededKbps({ width, height }: PixelSize, fps: number): number {
  return (width * height * fps * BITS_PER_PIXEL) / 1000
}

function totalKbps(bytes: number, seconds: number): number {
  return (bytes * 8 * USABLE_PART) / 1000 / (seconds + 1)
}

export function fitWeight(
  size: PixelSize,
  fps: number,
  seconds: number,
  sound: boolean,
  maxMegabytes: number | undefined,
) {
  const asked = (maxMegabytes ?? Number.POSITIVE_INFINITY) * EDIT_LIMITS.megabyte
  const maxBytes = Math.floor(Math.min(asked, LIBRARY_LIMITS.videoBytes))
  const total = totalKbps(maxBytes, seconds)
  const audio = sound ? (total < LOW_TOTAL_KBPS ? LOW_AUDIO_KBPS : AUDIO_KBPS) : 0
  const video = Math.min(MAX_VIDEO_KBPS, Math.floor(total - audio - CONTAINER_KBPS))
  if (maxMegabytes === undefined) return { size, video, audio, maxBytes }
  const side = Math.min(size.width, size.height)
  const scale = Math.min(1, Math.sqrt(Math.max(0, video) / neededKbps(size, fps)))
  if (side * scale < Math.min(SMALLEST_SIDE, side)) {
    const good = resized(size, Math.min(1, GOOD_SIDE / side))
    const kbps = neededKbps(good, fps) + (sound ? AUDIO_KBPS : 0) + CONTAINER_KBPS
    const megabytes = Math.ceil(
      (kbps * 1000 * (seconds + 1)) / 8 / USABLE_PART / EDIT_LIMITS.megabyte,
    )
    throw new AgentToolError(
      "too_small",
      `Con ${shown(maxMegabytes)} MB, un vídeo de ${shown(rounded(seconds))} s se vería muy mal. Un peso razonable es ${megabytes} MB. También se puede acortar.`,
      "maxMegabytes",
    )
  }
  return { size: resized(size, scale), video, audio, maxBytes }
}

function framing(
  { width, height }: PixelSize,
  fit: string,
  clip: Pick<VideoClip, "focusX" | "focusY">,
  at: number | string,
): string {
  const inside = `scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`
  const cover = (w: number, h: number) =>
    `scale=w=${w}:h=${h}:force_original_aspect_ratio=increase:force_divisible_by=2`
  if (fit === "crop") {
    const x = `clip(iw*${clip.focusX}-ow/2\\,0\\,iw-ow)`
    const y = `clip(ih*${clip.focusY}-oh/2\\,0\\,ih-oh)`
    return `${cover(width, height)},crop=w=${width}:h=${height}:x=${x}:y=${y},setsar=1`
  }
  if (fit !== "blur") {
    return `${inside},pad=w=${width}:h=${height}:x=(ow-iw)/2:y=(oh-ih)/2:color=0x${fit.slice(1)}`
  }
  const small = resized({ width, height }, 1 / BLUR_PART)
  return [
    `split[front${at}][back${at}]`,
    `[back${at}]${cover(small.width, small.height)},crop=w=${small.width}:h=${small.height},gblur=sigma=3,scale=w=${width}:h=${height},setsar=1[blur${at}]`,
    `[front${at}]${inside}[whole${at}]`,
    `[blur${at}][whole${at}]overlay=x=(W-w)/2:y=(H-h)/2`,
  ].join(";")
}

function chain(...filters: readonly string[]): string {
  return filters.filter((filter) => filter !== "").join(",")
}

function tickOf(rate: string): string {
  const [frames, seconds = "1"] = rate.split("/")
  return `${seconds}/${frames}`
}

interface ZoomPart {
  readonly from: number
  readonly to: number
  readonly zoom?: Zoom
  readonly first: number
  readonly total: number
}

function zoomParts(
  zooms: readonly Zoom[],
  begins: number,
  frames: number,
  fps: number,
): readonly ZoomPart[] {
  const parts: ZoomPart[] = []
  let done = 0
  const still = (to: number) => {
    if (to > done) parts.push({ from: done, to, first: 0, total: 0 })
  }
  for (const zoom of zooms.toSorted((one, other) => one.start - other.start)) {
    const start = Math.round((zoom.start - begins) * fps)
    const end = Math.round((zoom.end - begins) * fps)
    const from = Math.max(done, start)
    const to = Math.min(frames, end)
    if (to <= from) continue
    still(from)
    parts.push({ from, to, zoom, first: from - start, total: end - start })
    done = to
  }
  if (parts.length > 0) still(frames)
  return parts
}

function zoomPoint({ x, y }: Zoom, clip: ClipInput, size: PixelSize, fit: string): Point {
  const usual = focusIn(size, clip.video, fit !== "crop", { x: clip.focusX, y: clip.focusY })
  return { x: x ?? usual.x, y: y ?? usual.y }
}

function spareOf({ video }: ClipInput, { width, height }: PixelSize, fit: string): number {
  const sides = [video.width / width, video.height / height]
  return fit === "crop" ? Math.min(...sides) : Math.max(...sides)
}

function zoomedPicture(
  parts: readonly ZoomPart[],
  clip: ClipInput,
  at: number,
  size: PixelSize,
  fit: string,
  rate: string,
): string {
  const pads = (name: string) => parts.map((_part, index) => `[${name}${at}_${index}]`).join("")
  const back = `scale=w=${size.width}:h=${size.height},setsar=1`
  const shown = ({ zoom, first, total }: ZoomPart, name: string) => {
    if (zoom === undefined) return framing(size, fit, clip, name)
    const { scale, kind } = zoom
    const point = zoomPoint(zoom, clip, size, fit)
    if (kind === "cut") {
      const large = resized(size, scale)
      const x = Math.round((large.width - size.width) * point.x)
      const y = Math.round((large.height - size.height) * point.y)
      const window = `crop=w=${size.width}:h=${size.height}:x=${x}:y=${y}`
      return chain(framing(large, fit, clip, name), "format=yuv420p", window, "setsar=1")
    }
    const large = resized(size, Math.min(scale, Math.max(1, spareOf(clip, size, fit))))
    const moved = approach(point, scale, total, { first })
    return chain(framing(large, fit, clip, name), "format=yuv420p", moved, back)
  }
  return [
    `split=${parts.length}${pads("p")}`,
    ...parts.map((part, index) => {
      const end = index === parts.length - 1 ? "" : `:end_frame=${part.to}`
      const cut = `trim=start_frame=${part.from}${end},setpts=N`
      return `[p${at}_${index}]${cut},${shown(part, `${at}_${index}`)},format=yuv420p[q${at}_${index}]`
    }),
    `${pads("q")}concat=n=${parts.length}:v=1:a=0,settb=${tickOf(rate)},setpts=N`,
  ].join(";")
}

function leavingPicture(
  transition: Exclude<Transition, "black">,
  at: number,
  from: number,
  fps: number,
): string {
  const frames = Math.round(TRANSITION_SECONDS * fps)
  const fade = `format=yuva420p,fade=t=out:s=0:n=${frames}:alpha=1`
  const moves = {
    dissolve: fade,
    zoom: `${approach({ x: 0.5, y: 0.5 }, TRANSITION_ZOOM, frames)},${fade}`,
    slide: "",
  }
  const held = `[t${at}]tpad=stop_mode=clone:stop_duration=${2 * TRANSITION_SECONDS},trim=start_frame=${from}:end_frame=${from + frames},setpts=N`
  const part = `min(1,(n+1)/${frames})`
  const x = transition === "slide" ? `'-W*pow(${part},2)*(3-2*${part})'` : "0"
  return `${chain(held, moves[transition])}[o${at}];[n${at}][o${at}]overlay=x=${x}:y=0:eof_action=pass,format=yuv420p`
}

function shotPicture(
  shot: ShotInput,
  input: number,
  size: PixelSize,
  fps: number,
  rate: string,
): string {
  const { media, start, end, place, source } = shot
  const box = boxOf(place, size)
  const first = Math.round(start * fps)
  const frames = Math.round(end * fps) - first
  const name = `s${input}`
  if (source !== undefined) {
    return `[${input}:${source.index}]${chain(
      `fps=${rate}:start_time=0`,
      "scale=w=trunc(iw*sar/2)*2:h=trunc(ih/2)*2,setsar=1",
      source.color,
      `format=yuv420p,${BT709}`,
      framing(box, "crop", shot, name),
      `tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${frames},setpts=N+${first}`,
      "format=yuv420p",
    )}[${name}]`
  }
  const point = focusIn(box, media, false, { x: shot.focusX, y: shot.focusY })
  return `[${input}:v:0]${chain(
    "scale=out_color_matrix=bt709:out_range=tv",
    `format=yuv420p,${BT709}`,
    framing(resized(box, PHOTO_ZOOM), "crop", shot, name),
    `loop=loop=${frames - 1}:size=1,setpts=N`,
    approach(point, PHOTO_ZOOM, frames, { eased: false }),
    `scale=w=${box.width}:h=${box.height},setsar=1,format=yuv420p`,
    `settb=${tickOf(rate)},setpts=N+${first}`,
  )}[${name}]`
}

function shotInput({ path, from, start, end, source }: ShotInput): readonly string[] {
  if (source !== undefined) {
    return ["-ss", String(from), "-t", String(end - start), ...videoInput(path)]
  }
  return [
    ...["-protocol_whitelist", "file,pipe", "-format_whitelist", "png_pipe", "-f", "png_pipe"],
    ...["-codec_whitelist", "png", "-max_pixels", String(LIBRARY_LIMITS.imagePixels)],
    ...["-threads", "2", "-i", `file:${path}`],
  ]
}

function lengthOf(parts: readonly StillPart[]): number {
  return parts.reduce((sum, { start, end }) => sum + end - start, 0)
}

function inFrames(cuts: readonly Cut[], seconds: number, fps: number): readonly Cut[] {
  return cuts
    .map(({ start, end, ...cut }) => ({
      ...cut,
      start: Math.ceil(start * fps) / fps,
      end: end >= seconds ? seconds : Math.floor(end * fps) / fps,
    }))
    .filter(({ start, end }) => end > start)
}

function cutPicture(kept: readonly StillPart[], seconds: number, fps: number, rate: string) {
  const shown = kept.map(({ start, end }) => {
    const first = Math.round(start * fps)
    return end === seconds
      ? `gte(n\\,${first})`
      : `between(n\\,${first}\\,${Math.round(end * fps) - 1})`
  })
  const groups = Array.from(
    { length: Math.ceil(shown.length / SUM_LENGTH) },
    (_, at) => `(${shown.slice(at * SUM_LENGTH, (at + 1) * SUM_LENGTH).join("+")})`,
  )
  return `fps=${rate}:start_time=0,select=${groups.join("+")},setpts=N`
}

function cutSound(kept: readonly StillPart[], at: number): string {
  const samples = (seconds: number) => Math.round(seconds * SAMPLE_RATE)
  const fade = samples(EDGE_FADE)
  const pads = (name: string) => kept.map((_part, index) => `[${name}${at}_${index}]`).join("")
  return [
    `asplit=${kept.length}${pads("h")}`,
    ...kept.map((part, index) => {
      const [start, end] = [samples(part.start), samples(part.end)]
      return `[h${at}_${index}]atrim=start_sample=${start}:end_sample=${end},asetpts=PTS-STARTPTS,afade=t=in:ns=${fade},afade=t=out:ss=${end - start - fade}:ns=${fade}[k${at}_${index}]`
    }),
    `${pads("k")}concat=n=${kept.length}:v=0:a=1`,
  ].join(";")
}

function musicInput({ path, start }: MusicTrack, seconds: number): readonly string[] {
  return [
    ...["-stream_loop", "-1", "-ss", String(start), "-t", String(seconds)],
    ...audioInput(path),
  ]
}

function mixed(voice: boolean, sound: string, music: MusicTrack | undefined, seconds: number) {
  const even = sound === "even" ? `,${SPOKEN_LEVEL},aresample=48000,${SOUND}` : ""
  if (music === undefined) return voice ? [`[joined]anull${even}[a]`] : []
  const fade = Math.min(1, seconds / 4)
  const volume = `volume=${MUSIC_VOLUMES[music.volume]}dB`
  const track = `aresample=48000,${SOUND},${MUSIC_LEVEL},${volume},aresample=48000,${SOUND},apad=whole_dur=${seconds},atrim=end=${seconds},afade=t=out:st=${seconds - fade}:d=${fade}`
  if (!voice) return [`[music]${track}[a]`]
  return [
    `[joined]anull${even},asplit=2[voice][key]`,
    `[music]${track}[track]`,
    `[track][key]${DUCK}[low]`,
    "[voice][low]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:level=0:latency=1[a]",
  ]
}

export function planEdit(
  inputs: readonly ClipInput[],
  { shape, fit, maxMegabytes, sound: wantedSound = "keep", zooms: askedZooms = [] }: VideoChanges,
  output: string,
  {
    subtitles = false,
    music,
    shots: askedShots = [],
  }: {
    subtitles?: boolean
    music?: MusicTrack | undefined
    shots?: readonly ShotInput[]
  } = {},
): EditPlan {
  const [first] = inputs
  if (first === undefined) throw refuse("Falta el vídeo que hay que editar.", "clips")
  const { width, height } = first.video
  const own = resized(first.video, Math.min(1, SHOWN_SIDE / Math.max(width, height)))
  const fastest = inputs.reduce(
    (best, { source }) => (fpsOf(source) > fpsOf(best) ? source : best),
    first.source,
  )
  const fps = Math.min(MAX_FPS, fpsOf(fastest))
  let joinedSeconds = 0
  const parts = inputs.map((clip, at) => {
    const range = askedRange(clip, at)
    const cuts = inFrames(clip.cuts ?? [], range.seconds, fps)
    const kept = without([{ start: 0, end: range.seconds }], cuts)
    if (cuts.length > 0 && lengthOf(kept) < EDIT_LIMITS.minSeconds) {
      throw refuse(
        "Sin esas palabras no queda nada de este vídeo. Quita el vídeo de clips o deja alguna.",
        `clips[${at}]`,
      )
    }
    const begins = joinedSeconds
    const lasts = lengthOf(kept)
    joinedSeconds += lasts
    return { clip, ...range, cuts, kept, begins, lasts }
  })
  const seconds = parts.reduce((sum, { kept }) => sum + lengthOf(kept), 0)
  if (seconds > MAX_VIDEO_SECONDS) {
    throw refuse(`El resultado no puede durar más de ${MAX_VIDEO_SECONDS / 60} minutos.`, "clips")
  }
  const sound = wantedSound !== "mute" && inputs.some(({ source }) => source.sound)
  const heard = sound || music !== undefined
  const wanted = shape === undefined ? own : VIDEO_SHAPES[shape]
  const { size, video, audio, maxBytes } = fitWeight(wanted, fps, seconds, heard, maxMegabytes)
  const rate = fps === MAX_FPS ? String(MAX_FPS) : fastest.rate
  const zooms = placedUntil(askedZooms, seconds)
  const shots = placedUntil(askedShots, seconds)
  const enlarged = new Set<number>()
  const graph = parts.flatMap(({ clip, seconds: length, cuts, kept, begins, lasts }, at) => {
    const cut = cuts.length > 0
    const frames = Math.round(lasts * fps)
    const moved = zoomParts(zooms.inside, begins, frames, fps)
    for (const { number, scale, start, end } of zooms.inside) {
      const seen = start < begins + lasts && end > begins
      if (seen && scale > spareOf(clip, size, fit) * SPARE_MARGIN) enlarged.add(number)
    }
    const enters = at === 0 ? undefined : clip.transition
    const leaves = inputs[at + 1]?.transition
    const dark = Math.round((TRANSITION_SECONDS / 2) * fps)
    const { index, color, sound: spoken } = clip.source
    const picture = chain(
      cut
        ? cutPicture(kept, length, fps, rate)
        : moved.length > 0
          ? `fps=${rate}:start_time=0`
          : "",
      "scale=w=trunc(iw*sar/2)*2:h=trunc(ih/2)*2,setsar=1",
      color,
      `format=yuv420p,${BT709}`,
      moved.length > 0
        ? zoomedPicture(moved, clip, at, size, fit, rate)
        : framing(size, fit, clip, at),
      inputs.length > 1 ? `fps=${rate}:start_time=0` : "",
      "format=yuv420p",
      enters === "black" ? `fade=t=in:s=0:n=${dark}` : "",
      leaves === "black" ? `fade=t=out:s=${frames - dark}:n=${dark}` : "",
    )
    const held = enters === undefined || enters === "black" ? undefined : enters
    const before = parts[at - 1]
    const joinedPicture =
      held === undefined || before === undefined
        ? picture
        : `${picture}[n${at}];${leavingPicture(held, at, Math.round(before.lasts * fps), fps)}`
    const ends =
      leaves === undefined || leaves === "black" ? `[v${at}]` : `,split[v${at}][t${at + 1}]`
    const voice = spoken
      ? `[${at}:a:0]aresample=48000:async=1:first_pts=0,${SOUND},apad=whole_dur=${length}`
      : `anullsrc=r=48000:cl=stereo,${SOUND}`
    const quiet = chain(
      enters === undefined ? "" : `afade=t=in:d=${EDGE_FADE}`,
      leaves === undefined ? "" : `afade=t=out:st=${lasts - EDGE_FADE}:d=${EDGE_FADE}`,
    )
    return [
      `[${at}:${index}]${joinedPicture}${ends}`,
      ...(sound
        ? [`${chain(voice, `atrim=end=${length}`, cut ? cutSound(kept, at) : "", quiet)}[a${at}]`]
        : []),
    ]
  })
  const pads = parts.map((_part, at) => `[v${at}]${sound ? `[a${at}]` : ""}`).join("")
  const joined = `${pads}concat=n=${parts.length}:v=1:a=${sound ? 1 : 0}[shown]${sound ? "[joined]" : ""}`
  const firstShot = parts.length + (music === undefined ? 0 : 1)
  const covered = shots.inside.flatMap((shot, at) => {
    const { x, y } = boxOf(shot.place, size)
    const input = firstShot + at
    return [
      shotPicture(shot, input, size, fps, rate),
      `[c${at}][s${input}]overlay=x=${x}:y=${y}:eof_action=pass[c${at + 1}]`,
    ]
  })
  const over = covered.length === 0 ? [] : [`[shown]fps=${rate}:start_time=0[c0]`, ...covered]
  const tail = [
    ...over,
    `[${over.length === 0 ? "shown" : `c${shots.inside.length}`}]${subtitles ? SUBTITLES : "null"}[v]`,
    ...mixed(sound, wantedSound, music, seconds).map((filter) =>
      filter.replace("[music]", `[${parts.length}:a:0]`),
    ),
  ]
  const script = [...graph, joined, ...tail].join(";")
  const dynamic =
    zooms.inside.length + shots.inside.length > 0 ||
    inputs.some(({ transition }) => transition !== undefined)
  return {
    seconds,
    maxBytes,
    size,
    graph: dynamic ? script : undefined,
    moves: {
      zooms: { ...zooms.placed, enlarged: [...enlarged].sort((one, other) => one - other) },
      shots: shots.placed,
    },
    ranges: parts.map(({ from, seconds: length, cuts }) => ({ from, seconds: length, cuts })),
    args: [
      ...WRITE,
      ...["-nostats", "-progress", "pipe:1", "-filter_complex_threads", "2"],
      ...parts.flatMap(({ clip, from, seconds: length }) => [
        ...["-ss", String(from), "-t", String(length)],
        ...videoInput(clip.path),
      ]),
      ...(music === undefined ? [] : musicInput(music, seconds)),
      ...shots.inside.flatMap(shotInput),
      ...(dynamic ? ["-/filter_complex", GRAPH_FILE] : ["-filter_complex", script]),
      ...["-map", "[v]", ...(heard ? ["-map", "[a]"] : []), ...NO_METADATA],
      ...encodeArgs(video, video, audio),
      ...["-fs", String(maxBytes), "-f", "mp4", `file:${output}`],
    ],
  }
}

const FRAME_RATE = 30
const CLIP_QUALITY = "16"
const CLIP_KEYFRAMES = "15"
const EDGE_FADE = 0.03
const SAMPLE_RATE = 48_000
const LIMIT = "alimiter=limit=0.8:level=0:latency=1"

export function clipArgs(
  { video, path, source }: Pick<ClipInput, "video" | "path" | "source">,
  { start, seconds }: Pick<PlacedClip, "start" | "seconds">,
  output: string,
): readonly string[] {
  const cover = Math.max(VIDEO_SIZE.width / video.width, VIDEO_SIZE.height / video.height)
  const { width, height } = resized(video, Math.min(1, cover))
  const picture = chain(
    `scale=w=${width}:h=${height},setsar=1`,
    source.color,
    `format=yuv420p,${BT709}`,
    `fps=${FRAME_RATE}:start_time=0,tpad=stop_mode=clone:stop_duration=1`,
  )
  return [
    ...[...WRITE, "-ss", String(start), "-t", String(seconds), ...videoInput(path)],
    ...["-map", `0:${source.index}`, "-an", ...NO_METADATA, "-filter_threads", "2", "-vf", picture],
    ...["-t", String(seconds), "-c:v", "libx264", "-preset", "veryfast", "-crf", CLIP_QUALITY],
    ...["-g", CLIP_KEYFRAMES, "-threads", "2", "-movflags", "+faststart"],
    ...["-f", "mp4", `file:${output}`],
  ]
}

export const MIX_FILE = "mix.wav"
export const LOUDNESS_FILE = "loudness.txt"
const LOUDNESS = -14
export const QUIETEST = -50
const MOST_GAIN = 24
const MEASURE = `ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=${LOUDNESS_FILE}`

export interface HeardClip extends Pick<PlacedClip, "at" | "start" | "seconds"> {
  readonly path: string
  readonly gain: number
}

export function gainOf(report: string): number {
  const heard = Number([...report.matchAll(/r128\.I=(-?[\d.]+)/g)].at(-1)?.[1] ?? QUIETEST)
  return heard <= QUIETEST ? 0 : Math.min(MOST_GAIN, LOUDNESS - heard)
}

export function heardInput({
  path,
  start,
  seconds,
}: Omit<HeardClip, "at" | "gain">): readonly string[] {
  return ["-ss", String(start), "-t", String(seconds), ...videoInput(path)]
}

export function loudnessArgs(clip: Omit<HeardClip, "at" | "gain">): readonly string[] {
  return [
    ...[...WRITE, ...heardInput(clip), "-map", "0:a:0", "-vn", ...NO_METADATA],
    ...["-af", MEASURE, "-f", "null", "-"],
  ]
}

export function mixArgs(
  heard: readonly HeardClip[],
  music: MusicTrack | undefined,
  seconds: number,
): readonly string[] {
  const voices = heard.map(
    ({ at, seconds: length, gain }, index) =>
      `[${index}:a:0]aresample=48000:async=1:first_pts=0,${SOUND},volume=${gain.toFixed(1)}dB,apad=whole_dur=${length},atrim=end=${length},afade=t=in:d=${EDGE_FADE},afade=t=out:st=${length - EDGE_FADE}:d=${EDGE_FADE},adelay=${Math.round(at * 1000)}:all=1[a${index}]`,
  )
  const pads = heard.map((_clip, index) => `[a${index}]`).join("")
  const joined = `${pads}amix=inputs=${heard.length}:normalize=0,apad=whole_dur=${seconds},atrim=end=${seconds}[joined]`
  const mix = mixed(heard.length > 0, "keep", music, seconds).map((filter) =>
    filter.replace("[music]", `[${heard.length}:a:0]`),
  )
  return [
    ...[...WRITE, ...heard.flatMap(heardInput)],
    ...(music === undefined ? [] : musicInput(music, seconds)),
    ...["-filter_complex_threads", "2", "-filter_complex"],
    [...voices, ...(heard.length > 0 ? [joined] : []), ...mix, `[a]${MEASURE}[out]`].join(";"),
    ...["-map", "[out]", ...NO_METADATA, "-c:a", "pcm_f32le", "-f", "wav", `file:${MIX_FILE}`],
  ]
}

export function soundArgs(picture: string, gain: number, output: string): readonly string[] {
  return [
    ...[...WRITE, ...videoInput(picture), "-protocol_whitelist", "file,pipe"],
    ...["-f", "wav", "-i", `file:${MIX_FILE}`, "-map", "0:v:0", "-map", "1:a:0", ...NO_METADATA],
    ...["-af", `volume=${gain.toFixed(1)}dB,${LIMIT}`, "-c:v", "copy"],
    ...["-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`, "-ac", "2", "-movflags", "+faststart"],
    ...["-f", "mp4", `file:${output}`],
  ]
}

export function sheetTimes(total: number, start?: number, end?: number): readonly number[] {
  const { from, seconds } = rangeOf(total, start, end, "start")
  return Array.from(
    { length: SHEET_FRAMES },
    (_, at) => Math.round((from + ((at + 0.5) * seconds) / SHEET_FRAMES) * 100) / 100,
  )
}

export interface StillPart {
  readonly start: number
  readonly end: number
}

export const STILL_FILE = "still.txt"
export const STILL_LIMITS = { inside: 1.5, closing: 3 }
const STILL_NOISE = 0.0005
const STILL_SECONDS = 0.5

export function stillArgs(path: string): readonly string[] {
  return [
    ...[...WRITE, ...videoInput(path), "-map", "0:v:0", ...NO_METADATA],
    "-vf",
    `scale=270:-2,freezedetect=n=${STILL_NOISE}:d=${STILL_SECONDS},metadata=mode=print:file=${STILL_FILE}`,
    ...["-f", "null", "-"],
  ]
}

export function stillParts(report: string, seconds: number): readonly StillPart[] {
  const times = (name: string) =>
    [...report.matchAll(new RegExp(`freeze_${name}=([\\d.]+)`, "g"))].map(
      ([, time]) => Math.round(Number(time) * 100) / 100,
    )
  const ends = times("end")
  return times("start").map((start, at) => ({ start, end: ends[at] ?? seconds }))
}

export function without(
  parts: readonly StillPart[],
  taken: readonly StillPart[],
): readonly StillPart[] {
  return taken.reduce(
    (left, { start, end }) =>
      left.flatMap((part) =>
        [
          { start: part.start, end: Math.min(part.end, start) },
          { start: Math.max(part.start, end), end: part.end },
        ].filter((rest) => rest.end > rest.start),
      ),
    parts,
  )
}

export function movingParts(
  report: string,
  { at, seconds }: Pick<PlacedClip, "at" | "seconds">,
): readonly StillPart[] {
  return without([{ start: 0, end: seconds }], stillParts(report, seconds)).map(
    ({ start, end }) => ({ start: at + start, end: at + end }),
  )
}

export function deadParts(
  still: readonly StillPart[],
  moving: readonly StillPart[],
): readonly StillPart[] {
  return without(still, moving).filter(({ start, end }) => end - start >= STILL_SECONDS)
}

export function tooStill(parts: readonly StillPart[], seconds: number): readonly StillPart[] {
  const { inside, closing } = STILL_LIMITS
  return parts.filter(({ start, end }) => end - start > (end >= seconds ? closing : inside))
}

export function sheetArgs(
  path: string,
  output: string,
  { index, color }: VideoSource,
  times: readonly number[],
): readonly string[] {
  const cells = times.map((_time, at) => {
    const cell = chain(
      "trim=end_frame=1",
      `scale=w=${SHEET_CELL}:h=${SHEET_CELL}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`,
      color,
      "format=yuv420p,sidedata=mode=delete,setpts=PTS-STARTPTS",
    )
    return `[${at}:${index}]${cell}[f${at}]`
  })
  const pads = times.map((_time, at) => `[f${at}]`).join("")
  const sheet = `${pads}concat=n=${times.length}:v=1,tile=${SHEET_SIDE}x${SHEET_SIDE}:padding=8,format=yuvj420p[sheet]`
  return [
    ...WRITE,
    ...["-filter_complex_threads", "2"],
    ...times.flatMap((time) => ["-ss", String(time), ...videoInput(path)]),
    ...["-filter_complex", [...cells, sheet].join(";"), "-map", "[sheet]", ...NO_METADATA],
    ...["-frames:v", "1", "-c:v", "mjpeg", "-threads", "2", "-q:v", "4"],
    ...["-f", "image2", "-update", "1", `file:${output}`],
  ]
}
