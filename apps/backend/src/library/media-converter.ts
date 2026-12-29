import { spawn } from "node:child_process"
import { constants, setPriority } from "node:os"
import { dirname } from "node:path"
import type { Readable } from "node:stream"
import {
  type AudioFormat,
  type ConversionProgress,
  LIBRARY_LIMITS,
  PART_SYSTEMS,
} from "@aivora/contracts"
import { type Fields, isFields } from "../agent-tools/agent-tool.ts"
import { killTree } from "../providers/probe-cli.ts"
import { mp4FileInfo } from "../videos/mp4.ts"
import type { FfmpegTools } from "../videos/video-suite.ts"
import { cancelled, LibraryError } from "./library-store.ts"

const THREADS = "2"
const SHOWN_SIDE = 1920
const MAX_FPS = "60"
const MAX_VIDEO_PIXELS = 8192 * 4320
export const MAX_VIDEO_SECONDS = 10 * 60
const MAX_LOST_MS = 1000
const PROBE_TIMEOUT_MS = 20_000
const PHOTO_TIMEOUT_MS = 60_000
const VIDEO_TIMEOUT_MS = 30 * 60 * 1000
const MAX_REPORT_LENGTH = 8 * 1024 * 1024
export const AUDIO_KBPS = 160
export const MAX_VIDEO_KBPS = 10_000
const AUDIO_FILES = "usar audios"
const PHONE_FILES = "usar fotos HEIC y vídeos de iPhone"
const WEBP_FILES = "usar fotos WebP de internet"
const PHOTO_DECODERS = { mov: "hevc", webp_pipe: "webp" }
const VIDEO_DECODERS =
  "hevc,h264,mpeg4,mjpeg,prores,aac,alac,mp3,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_f32le"
const AUDIO_DECODERS =
  "aac,alac,mp3,mp3float,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_f32le"
const HDR_TRANSFERS = ["arib-std-b67", "smpte2084"]
const COLOR_TAGS = ["color_primaries", "color_transfer", "color_space"]
const SDR = "zscale=p=bt709:t=bt709:m=bt709:r=tv"
const HDR_TO_SDR = [
  "zscale=t=linear:npl=100",
  "format=gbrpf32le",
  "zscale=p=bt709",
  "tonemap=hable:desat=0",
  "zscale=t=bt709:m=bt709:r=tv",
].join(",")

export type PhotoFormat = "mov" | "webp_pipe"

export interface MediaConverter {
  photo(input: string, output: string, signal: AbortSignal, format?: PhotoFormat): Promise<void>
  video(
    input: string,
    output: string,
    signal: AbortSignal,
    onProgress: (progress: ConversionProgress) => void,
  ): Promise<void>
  audio(
    input: string,
    output: string,
    format: AudioFormat,
    signal: AbortSignal,
    onProgress: (progress: ConversionProgress) => void,
  ): Promise<number>
  work<T>(signal: AbortSignal, work: (media: MediaWork) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export interface MediaWork {
  probe(input: string): Promise<VideoSource>
  run(
    args: readonly string[],
    onSeconds?: (seconds: number) => void,
    folder?: string,
  ): Promise<void>
  listen(
    cli: string,
    args: readonly string[],
    folder: string,
    onPercent: (percent: number) => void,
  ): Promise<void>
}

export interface MediaConverterOptions {
  readonly tools: () => FfmpegTools | undefined
  readonly supported?: boolean
  readonly videoTimeoutMs?: number
}

interface PhotoSource {
  readonly label: string
}

export interface VideoSource {
  readonly index: number
  readonly seconds: number
  readonly color: string
  readonly rate: string
  readonly sound: boolean
}

function damaged(what: string): LibraryError {
  return new LibraryError("invalid_file", `${what} o no se puede leer.`)
}

const damagedPhoto = () => damaged("La foto está dañada")
const damagedAudio = () => damaged("El audio está dañado")
const damagedVideo = () => damaged("El vídeo está dañado")
const failedSpeech = () =>
  new LibraryError(
    "library_failed",
    "El motor de voz no pudo escuchar el vídeo. Puedes intentarlo otra vez.",
  )
const unreadableVideo = () =>
  new LibraryError(
    "invalid_file",
    "FFmpeg no pudo procesar el vídeo: está dañado o usa un formato que Aivora no admite.",
  )

function fieldsIn(value: unknown): readonly Fields[] {
  return Array.isArray(value) ? value.filter(isFields) : []
}

function isDefault({ disposition }: Fields): boolean {
  return isFields(disposition) && disposition.default === 1
}

function readReport(stdout: string): Fields {
  try {
    const report: unknown = JSON.parse(stdout)
    if (isFields(report)) return report
  } catch {}
  return {}
}

export function photoSource(stdout: string, format: PhotoFormat = "mov"): PhotoSource {
  const report = readReport(stdout)
  const grid = fieldsIn(report.stream_groups).find(
    (group) => group.type === "Tile Grid" && isDefault(group),
  )
  const picture =
    grid === undefined
      ? fieldsIn(report.streams).find(
          (stream) => stream.codec_type === "video" && (format !== "mov" || isDefault(stream)),
        )
      : fieldsIn(grid.components)[0]
  const width = Number(picture?.width)
  const height = Number(picture?.height)
  if (picture === undefined || !(width > 0 && height > 0)) throw damagedPhoto()
  const { imagePixels, imageSide } = LIBRARY_LIMITS
  if (width * height > imagePixels || Math.max(width, height) > imageSide) {
    throw new LibraryError(
      "too_large",
      `Mide ${width} × ${height} píxeles y el máximo es ${imagePixels / 1_000_000} megapíxeles y ${imageSide} píxeles por lado.`,
    )
  }
  if (Number(picture.coded_width) * Number(picture.coded_height) > imagePixels * 1.25) {
    throw damagedPhoto()
  }
  return { label: grid === undefined ? `0:${picture.index}` : `0:g:${grid.index}` }
}

export function videoSource(stdout: string): VideoSource {
  const report = readReport(stdout)
  const streams = fieldsIn(report.streams)
  const video = streams.find(
    ({ codec_type, disposition }) =>
      codec_type === "video" && !(isFields(disposition) && disposition.attached_pic === 1),
  )
  const format = isFields(report.format) ? report.format : {}
  const seconds = Number(video?.duration ?? format.duration)
  if (video === undefined || !(seconds > 0)) throw damagedVideo()
  if (seconds > MAX_VIDEO_SECONDS) {
    throw new LibraryError(
      "too_large",
      `El vídeo dura más de ${MAX_VIDEO_SECONDS / 60} minutos. Recórtalo y vuelve a añadirlo.`,
    )
  }
  if (Number(video.width) * Number(video.height) > MAX_VIDEO_PIXELS) {
    throw new LibraryError("too_large", "El vídeo tiene demasiados píxeles.")
  }
  const known = COLOR_TAGS.every((tag) => !["undefined", "unknown"].includes(String(video[tag])))
  const color = HDR_TRANSFERS.includes(String(video.color_transfer)) ? HDR_TO_SDR : known ? SDR : ""
  const rate = String(video.avg_frame_rate)
  return {
    index: Number(video.index),
    seconds,
    color,
    rate: /^[1-9]\d*\/[1-9]\d*$/.test(rate) ? rate : "30/1",
    sound: streams.some(({ codec_type }) => codec_type === "audio"),
  }
}

export function audioSeconds(stdout: string): number {
  const report = readReport(stdout)
  const audio = fieldsIn(report.streams).find(({ codec_type }) => codec_type === "audio")
  const format = isFields(report.format) ? report.format : {}
  const seconds = Number(audio?.duration ?? format.duration)
  if (audio === undefined || !(seconds > 0)) throw damagedAudio()
  if (seconds > MAX_VIDEO_SECONDS) {
    throw new LibraryError(
      "too_large",
      `El audio dura más de ${MAX_VIDEO_SECONDS / 60} minutos. Recórtalo y vuelve a añadirlo.`,
    )
  }
  return seconds
}

export function audioInput(input: string, format: AudioFormat = "mov"): readonly string[] {
  return inputArgs(input, AUDIO_DECODERS, LIBRARY_LIMITS.imagePixels, format)
}

export function audioArgs(input: string, output: string, format: AudioFormat): readonly string[] {
  return [
    ...WRITE,
    ...audioInput(input, format),
    ...["-map", "0:a:0", "-vn", ...NO_METADATA, "-threads", THREADS],
    ...["-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`, "-ac", "2", "-ar", "48000"],
    ...["-movflags", "+faststart", "-f", "mp4", `file:${output}`],
  ]
}

export function videoInput(input: string): readonly string[] {
  return inputArgs(input, VIDEO_DECODERS, MAX_VIDEO_PIXELS)
}

function inputArgs(
  input: string,
  decoders: string,
  pixels: number,
  format: AudioFormat | PhotoFormat = "mov",
): readonly string[] {
  return [
    ...["-protocol_whitelist", "file,pipe", "-format_whitelist", format, "-f", format],
    ...["-codec_whitelist", decoders, "-max_pixels", String(pixels), "-threads", THREADS],
    ...["-i", `file:${input}`],
  ]
}

const QUIET = ["-hide_banner", "-v", "error"]
export const WRITE = [...QUIET, "-nostdin", "-y"]
export const NO_METADATA = ["-map_metadata", "-1", "-map_chapters", "-1", "-dn", "-sn"]

export function photoArgs(
  input: string,
  output: string,
  { label }: PhotoSource,
  format: PhotoFormat = "mov",
) {
  const side = LIBRARY_LIMITS.storedSide
  return [
    ...WRITE,
    ...["-filter_complex_threads", THREADS],
    ...inputArgs(input, PHOTO_DECODERS[format], LIBRARY_LIMITS.imagePixels, format),
    "-filter_complex",
    `[${label}]scale=w=min(iw\\,${side}):h=min(ih\\,${side}):force_original_aspect_ratio=decrease,format=${format === "mov" ? "rgb24" : "rgba"}[photo]`,
    ...["-map", "[photo]", "-frames:v", "1", ...NO_METADATA],
    ...["-c:v", "png", "-f", "image2", "-update", "1", `file:${output}`],
  ]
}

export function encodeArgs(rate: number, buffer: number, audio = AUDIO_KBPS): readonly string[] {
  return [
    ...["-fpsmax", MAX_FPS, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20"],
    ...["-maxrate", `${rate}k`, "-bufsize", `${buffer}k`, "-threads", THREADS],
    ...["-c:a", "aac", "-b:a", `${audio}k`, "-ac", "2", "-movflags", "+faststart"],
  ]
}

export function videoArgs(
  input: string,
  output: string,
  { index, seconds, color }: Pick<VideoSource, "index" | "seconds" | "color">,
) {
  const { videoBytes } = LIBRARY_LIMITS
  const fitting = Math.floor((videoBytes * 8 * 0.9) / seconds / 1000) - AUDIO_KBPS
  const rate = Math.min(MAX_VIDEO_KBPS, fitting)
  const size = `scale=w=min(iw\\,${SHOWN_SIDE}):h=min(ih\\,${SHOWN_SIDE}):force_original_aspect_ratio=decrease:force_divisible_by=2`
  const filters = [size, color, "format=yuv420p", "sidedata=mode=delete"]
  return [
    ...WRITE,
    ...["-nostats", "-progress", "pipe:1"],
    ...videoInput(input),
    ...["-map", `0:${index}`, "-map", "0:a:0?", ...NO_METADATA],
    ...["-filter_threads", THREADS, "-vf", filters.filter((filter) => filter !== "").join(",")],
    ...encodeArgs(rate, rate * 2),
    ...["-fs", String(videoBytes), "-f", "mp4", `file:${output}`],
  ]
}

interface RunOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly failure: () => LibraryError
  readonly onLine?: (line: string) => void
  readonly folder?: string | undefined
  readonly spoken?: boolean
}

async function run(
  binary: string,
  args: readonly string[],
  { signal, timeoutMs, failure, onLine, folder = dirname(binary), spoken = false }: RunOptions,
): Promise<string> {
  if (signal.aborted) throw cancelled()
  const child = spawn(binary, args, {
    cwd: folder,
    env: { SystemRoot: process.env.SystemRoot },
    stdio: spoken ? ["ignore", "ignore", "pipe"] : ["ignore", "pipe", "ignore"],
    windowsHide: true,
  })
  const report = (spoken ? child.stderr : child.stdout) as Readable
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", resolve)
  })
  ended.catch(() => undefined)
  try {
    if (child.pid !== undefined) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {}
  let output = ""
  report.setEncoding("utf8")
  report.on("data", (chunk: string) => {
    output += chunk
    if (onLine === undefined) {
      if (output.length > MAX_REPORT_LENGTH) killTree(child)
      return
    }
    const lines = output.split("\n")
    output = lines.pop() ?? ""
    for (const line of lines) onLine(line)
  })
  let late = false
  const stop = () => killTree(child)
  const timer = setTimeout(() => {
    late = true
    stop()
  }, timeoutMs)
  signal.addEventListener("abort", stop, { once: true })
  try {
    const code = await ended.catch(() => {
      throw new LibraryError("library_failed", "No se pudo abrir la herramienta de vídeo.")
    })
    if (signal.aborted) throw cancelled()
    if (late) {
      throw new LibraryError("too_large", "La conversión tardó demasiado. Prueba con otro archivo.")
    }
    if (code !== 0) throw failure()
    return output
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
  }
}

export function createMediaConverter({
  tools,
  supported = true,
  videoTimeoutMs = VIDEO_TIMEOUT_MS,
}: MediaConverterOptions): MediaConverter {
  const closing = new AbortController()
  let last: Promise<unknown> = Promise.resolve()

  function next<T>(
    requested: AbortSignal,
    use: string,
    work: (tools: FfmpegTools, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const found = tools()
    if (found === undefined) {
      return Promise.reject(
        new LibraryError(
          supported ? "converter_missing" : "library_failed",
          supported
            ? `Para ${use} falta instalar FFmpeg en Ajustes › Vídeo e imágenes.`
            : `Para ${use} hace falta FFmpeg, que Aivora solo puede instalar en ${PART_SYSTEMS.ffmpeg}.`,
        ),
      )
    }
    const signal = AbortSignal.any([requested, closing.signal])
    const done = last.then(() => work(found, signal))
    last = done.catch(() => undefined)
    return done
  }

  function mediaOf(
    { ffmpeg, ffprobe }: FfmpegTools,
    signal: AbortSignal,
    failure: () => LibraryError,
  ): MediaWork {
    return {
      async probe(input) {
        const report = await run(
          ffprobe,
          [...QUIET, "-show_streams", "-show_format", "-of", "json", ...videoInput(input)],
          { signal, timeoutMs: PROBE_TIMEOUT_MS, failure },
        )
        return videoSource(report)
      },
      async run(args, onSeconds, folder) {
        await run(ffmpeg, args, {
          signal,
          timeoutMs: videoTimeoutMs,
          failure,
          folder,
          onLine: (line) => {
            const micros = Number(/^out_time_us=(\d+)/.exec(line)?.[1])
            if (Number.isFinite(micros)) onSeconds?.(micros / 1_000_000)
          },
        })
      },
      async listen(cli, args, folder, onPercent) {
        await run(cli, args, {
          signal,
          timeoutMs: videoTimeoutMs,
          failure: failedSpeech,
          folder,
          spoken: true,
          onLine: (line) => {
            const percent = Number(/progress = +(\d+)%/.exec(line)?.[1])
            if (Number.isFinite(percent)) onPercent(percent)
          },
        })
      },
    }
  }

  return {
    photo: (input, output, requested, format = "mov") =>
      next(
        requested,
        format === "mov" ? PHONE_FILES : WEBP_FILES,
        async ({ ffmpeg, ffprobe }, signal) => {
          const failure = damagedPhoto
          const report = await run(
            ffprobe,
            [
              ...QUIET,
              ...["-show_streams", "-show_stream_groups", "-of", "json"],
              ...inputArgs(input, PHOTO_DECODERS[format], LIBRARY_LIMITS.imagePixels, format),
            ],
            { signal, timeoutMs: PROBE_TIMEOUT_MS, failure },
          )
          const args = photoArgs(input, output, photoSource(report, format), format)
          await run(ffmpeg, args, { signal, timeoutMs: PHOTO_TIMEOUT_MS, failure })
        },
      ),
    video(input, output, requested, onProgress) {
      const done = next(requested, PHONE_FILES, async (found, signal) => {
        const media = mediaOf(found, signal, damagedVideo)
        const source = await media.probe(input)
        onProgress({ stage: "converting", percent: 0 })
        await media.run(videoArgs(input, output, source), (seconds) => {
          const percent = Math.min(99, Math.floor((seconds / source.seconds) * 100))
          onProgress({ stage: "converting", percent })
        })
        const made = mp4FileInfo(output)
        if (made === undefined || made.durationMs < source.seconds * 1000 - MAX_LOST_MS) {
          throw damagedVideo()
        }
      })
      if (tools() !== undefined) onProgress({ stage: "waiting", percent: 0 })
      return done
    },
    audio(input, output, format, requested, onProgress) {
      const done = next(requested, AUDIO_FILES, async ({ ffmpeg, ffprobe }, signal) => {
        const failure = damagedAudio
        const report = await run(
          ffprobe,
          [...QUIET, "-show_streams", "-show_format", "-of", "json", ...audioInput(input, format)],
          { signal, timeoutMs: PROBE_TIMEOUT_MS, failure },
        )
        audioSeconds(report)
        onProgress({ stage: "converting", percent: 0 })
        await run(ffmpeg, audioArgs(input, output, format), {
          signal,
          timeoutMs: videoTimeoutMs,
          failure,
        })
        const made = await run(
          ffprobe,
          [...QUIET, "-show_streams", "-show_format", "-of", "json", ...audioInput(output)],
          { signal, timeoutMs: PROBE_TIMEOUT_MS, failure },
        )
        return Math.round(audioSeconds(made) * 1000)
      })
      if (tools() !== undefined) onProgress({ stage: "waiting", percent: 0 })
      return done
    },
    work: (requested, work) =>
      next(requested, "ver o editar vídeos", (found, signal) =>
        work(mediaOf(found, signal, unreadableVideo)),
      ),
    async close() {
      closing.abort()
      await last
    },
  }
}
