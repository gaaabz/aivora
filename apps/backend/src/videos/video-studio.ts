import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { readFile, rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import {
  type AudioFile,
  type FileSource,
  type ImportedFile,
  isMediaId,
  mediaPath,
  type PieceMediaFile,
  VIDEO_SIZE,
  type VideoJob,
  type VideoStatus,
} from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import type { BrandStore } from "../brand/brand-store.ts"
import { ClientsStore } from "../clients/clients-store.ts"
import { pageFonts } from "../designs/design-renderer.ts"
import { type DesignSource, storeDesigned } from "../designs/design-source.ts"
import { type ImageStudio, unlessAborted } from "../images/image-studio.ts"
import type { LibraryStore } from "../library/library-store.ts"
import {
  type MediaConverter,
  type MediaWork,
  NO_METADATA,
  videoInput,
  WRITE,
} from "../library/media-converter.ts"
import { REMOVE } from "../managed-install.ts"
import {
  composeVideo,
  GSAP_FILE,
  imagePath,
  type PlacedClip,
  type VideoComposition,
  type VideoSource,
} from "./composition.ts"
import { type AskedWords, type NamedWords, namedInClips, withoutWords } from "./cut-words.ts"
import type { RenderVideo } from "./hyperframes.ts"
import { mp4FileInfo, mp4Info } from "./mp4.ts"
import {
  LEVELS_FILE,
  levelsArgs,
  longestCuts,
  NO_VOICE,
  type Pauses,
  pausesIn,
  type Rhythm,
} from "./silences.ts"
import {
  ARGS_FILE,
  type Correction,
  corrected,
  HEARD_FILE,
  listenArgs,
  readTranscript,
  SPEECH_FILE,
  type SpeechLanguage,
  type Transcript,
  transcriptOf,
  writeTranscript,
} from "./speech.ts"
import {
  chooseLetter,
  cuesOf,
  drawable,
  FONTS_FOLDER,
  fixedLayer,
  type IncludedLetter,
  type Layer,
  type Letter,
  lineLength,
  rulerOf,
  type SpokenPart,
  SUBTITLES_FILE,
  SYSTEM_LETTER,
  spokenIn,
  subtitlesDocument,
  wordCuesOf,
  wordsLayer,
} from "./subtitles.ts"
import {
  askedRange,
  type ClipInput,
  clipArgs,
  deadParts,
  type EditPlan,
  GRAPH_FILE,
  gainOf,
  type HeardClip,
  LOUDNESS_FILE,
  loudnessArgs,
  type MusicTrack,
  mixArgs,
  movingParts,
  type PlacedMoves,
  planEdit,
  STILL_FILE,
  type StillPart,
  sheetArgs,
  sheetTimes,
  soundArgs,
  stillArgs,
  stillParts,
  type VideoChanges,
  type VideoClip,
} from "./video-edit.ts"
import type { Shot, ShotInput } from "./video-moves.ts"
import type { VideoSuite, VideoTools } from "./video-suite.ts"
import {
  type PlacedTexts,
  subtitlesHeight,
  textsLayer,
  textsUntil,
  type VideoText,
} from "./video-texts.ts"

const MIME = "video/mp4"
const JOBS_DIR = "video-jobs"
const MAX_DRIFT_MS = 500
const STILL_TIMEOUT_MS = 20_000
const CLIP_DRIFT = 0.1

interface ChosenMusic extends Omit<MusicTrack, "path"> {
  readonly audio: AudioFile
}

export interface VideoRequest extends VideoSource {
  readonly clientId: string
  readonly pieceId: string
  readonly music?: ChosenMusic | undefined
}

export interface VideoLookRequest {
  readonly clientId: string
  readonly video: PieceMediaFile
  readonly start?: number | undefined
  readonly end?: number | undefined
}

export interface VideoLook {
  readonly seconds: number
  readonly sound: boolean
  readonly bytes: number
  readonly frames: readonly number[]
  readonly preview: Buffer
}

export interface VideoEditRequest extends VideoChanges {
  readonly clientId: string
  readonly name: string
  readonly clips: readonly (VideoClip & { readonly video: PieceMediaFile })[]
  readonly music?: ChosenMusic | undefined
  readonly shots?: readonly Shot[] | undefined
  readonly subtitles?: { readonly box: string | undefined; readonly words: boolean } | undefined
  readonly texts?:
    | { readonly box: string | undefined; readonly items: readonly VideoText[] }
    | undefined
  readonly silences?: Rhythm | undefined
  readonly removeWords?: readonly AskedWords[] | undefined
}

export interface CutSilences {
  readonly removed: number
  readonly seconds: number
  readonly whole: readonly { readonly clip: number; readonly sound: boolean }[]
}

export interface PlacedWords {
  readonly clip: number
  readonly second: number
  readonly text: string
}

export interface CutWords {
  readonly removed: readonly (PlacedWords & { readonly clear: boolean })[]
  readonly left: readonly (PlacedWords & { readonly why: "outside" | "guessed" | "unheard" })[]
  readonly seconds: number
}

export interface Drawing {
  readonly letter: string
  readonly withoutEmoji: boolean
  readonly texts?: PlacedTexts | undefined
}

export interface ListenRequest {
  readonly clientId: string
  readonly video: PieceMediaFile
  readonly language?: SpeechLanguage | undefined
}

export interface EditedVideo {
  readonly entry: ImportedFile
  readonly file: PieceMediaFile
  readonly bytes: number
  readonly drawing?: Drawing | undefined
  readonly silences?: CutSilences | undefined
  readonly words?: CutWords | undefined
  readonly moves?: PlacedMoves | undefined
}

export interface VideoStudio {
  readonly suite: VideoSuite
  status(): VideoStatus
  find(clientId: string, id: unknown): PieceMediaFile | undefined
  create(request: VideoRequest, signal: AbortSignal): Promise<PieceMediaFile>
  still(
    clientId: string,
    video: PieceMediaFile,
    signal: AbortSignal,
  ): Promise<readonly StillPart[] | undefined>
  look(request: VideoLookRequest, signal: AbortSignal): Promise<VideoLook>
  edit(request: VideoEditRequest, signal: AbortSignal): Promise<EditedVideo>
  listen(request: ListenRequest, signal: AbortSignal): Promise<Transcript>
  clientName(clientId: string): string | undefined
  correct(clientId: string, video: PieceMediaFile, corrections: readonly Correction[]): Transcript
  close(): Promise<void>
}

export interface VideoStudioOptions {
  readonly dir?: string
  readonly suite: VideoSuite
  readonly images: Pick<ImageStudio, "find">
  readonly render: RenderVideo
  readonly library: Pick<LibraryStore, "list" | "made">
  readonly converter: Pick<MediaConverter, "work">
  readonly brand: Pick<BrandStore, "sheet" | "ownFonts">
}

function chosen(music: ChosenMusic | undefined): DesignSource["music"] {
  return music && { audioId: music.audio.id, start: music.start, volume: music.volume }
}

function secondsOf(cuts: readonly StillPart[]): number {
  return cuts.reduce((sum, { start, end }) => sum + end - start, 0)
}

function wordsCut({ ranges }: EditPlan, named: readonly (readonly NamedWords[])[]): CutWords {
  const removed: CutWords["removed"][number][] = []
  const left: CutWords["left"][number][] = []
  const outside: CutWords["left"][number][] = []
  for (const [clip, { from, seconds, cuts }] of ranges.entries()) {
    const gone = new Set(cuts.flatMap(({ words = [] }) => words))
    const unclear = new Set(cuts.flatMap((cut) => cut.unclear ?? []))
    for (const { text, words, guessed } of named[clip] ?? []) {
      const placed = { clip, second: words[0]?.start ?? 0, text }
      const inside = words.filter(({ start, end }) => end > from && start < from + seconds)
      if (inside.length === 0) outside.push({ ...placed, why: "outside" })
      else if (inside.some((word) => gone.has(word))) {
        removed.push({ ...placed, clear: !inside.some((word) => unclear.has(word)) })
      } else left.push({ ...placed, why: guessed ? "guessed" : "unheard" })
    }
  }
  for (const word of outside) {
    const same = ({ second, text }: PlacedWords) => second === word.second && text === word.text
    if (!removed.some(same) && !left.some(same)) left.push(word)
  }
  return {
    removed,
    left,
    seconds: secondsOf(ranges.flatMap(({ cuts }) => cuts).filter(({ words }) => words)),
  }
}

function noFolder(): AgentToolError {
  return new AgentToolError("not_saved", "Aivora no tiene una carpeta donde guardar el vídeo.")
}

export function createVideoStudio({
  dir,
  suite,
  images,
  render,
  library,
  converter,
  brand,
}: VideoStudioOptions): VideoStudio {
  const jobs = new Map<symbol, VideoJob>()
  const closing = new AbortController()
  const ready: Promise<unknown> =
    dir === undefined ? Promise.resolve() : rm(join(dir, JOBS_DIR), REMOVE).catch(() => undefined)
  let last = ready
  const converting = new Set<Promise<unknown>>()
  const clipMotion = new Map<string, readonly StillPart[]>()

  function track<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    const settled = work.catch(() => undefined).finally(() => converting.delete(settled))
    converting.add(settled)
    return unlessAborted(work, signal)
  }

  async function removeJob(job: string): Promise<void> {
    await rm(job, REMOVE).catch(() => {
      process.stderr.write(`aivora-backend: ${job} could not be removed\n`)
    })
  }

  function sourcesOf({
    clientId,
    clips,
    music,
    shots = [],
  }: VideoEditRequest): readonly FileSource[] {
    const known = library.list(clientId)
    const photos = new Set(
      shots.filter(({ media }) => media.type === "image").map(({ media }) => media.id),
    )
    const used = [
      ...clips.map(({ video }) => video.id),
      ...(music === undefined ? [] : [music.audio.id]),
      ...shots.map(({ media }) => media.id),
    ]
    return [...new Set(used)].map((id) => ({
      id,
      name:
        known.find(({ file }) => file.id === id)?.name ??
        (photos.has(id) ? "Imagen creada en Aivora" : "Vídeo creado en Aivora"),
    }))
  }

  function clientName(clientId: string): string | undefined {
    if (dir === undefined) return undefined
    return new ClientsStore({ dir }).list().find(({ id }) => id === clientId)?.name
  }

  function trackOf(root: string, clientId: string, music: ChosenMusic | undefined) {
    if (music === undefined) return undefined
    return { ...music, path: join(root, mediaPath({ clientId, ...music.audio })) }
  }

  function fileOf(root: string, clientId: string, id: string): string {
    return join(root, mediaPath({ clientId, id, mime: MIME }))
  }

  function bundledFonts(): string | undefined {
    try {
      return suite.designTools().fonts
    } catch {
      return undefined
    }
  }

  function includedLetter(spoken: boolean): IncludedLetter {
    try {
      return { family: "Montserrat", file: suite.speechTools().font }
    } catch (error) {
      if (spoken) throw error
      return SYSTEM_LETTER
    }
  }

  function letterOf({ clientId, subtitles, texts }: VideoEditRequest): Letter | undefined {
    if (subtitles === undefined && texts === undefined) return undefined
    const included = includedLetter(subtitles !== undefined)
    return chooseLetter(brand, clientId, bundledFonts(), included)
  }

  function transcriptsOf(root: string, { clientId, clips }: VideoEditRequest) {
    return clips.map(({ video }) => readTranscript(root, clientId, video.id))
  }

  function writeDrawing(
    job: string,
    { size, ranges, seconds }: EditPlan,
    transcripts: readonly (Transcript | undefined)[],
    letter: Letter,
    { subtitles, texts }: VideoEditRequest,
  ): Drawing {
    const ruler = rulerOf(letter)
    const layers: Layer[] = []
    let withoutEmoji = false
    if (subtitles !== undefined) {
      const parts: readonly SpokenPart[] = ranges.map((range, at) => {
        const transcript = transcripts[at]
        const gone = range.cuts.flatMap(({ words = [] }) => words)
        return { ...range, transcript: transcript && withoutWords(transcript, gone) }
      })
      const spoken = spokenIn(parts)
      const words = spoken.map((word) => ({ ...word, ...drawable(word.text, ruler) }))
      withoutEmoji = subtitles.words && words.some(({ lost }) => lost)
      const layer = subtitles.words
        ? wordsLayer(
            wordCuesOf(
              words.filter(({ text }) => text !== ""),
              size,
              ruler,
              seconds,
            ),
            size,
            letter,
            subtitles.box,
          )
        : fixedLayer(cuesOf(spoken, lineLength(size, letter), seconds), size, letter, subtitles.box)
      if (layer.events.length === 0) {
        throw new AgentToolError(
          "no_speech",
          "En esta parte del vídeo no se oye hablar a nadie, así que no hay nada que subtitular.",
          "subtitles",
        )
      }
      layers.push(layer)
    }
    const placed = texts && textsUntil(texts.items, seconds, ruler)
    if (placed !== undefined) {
      const taken = subtitles === undefined ? 0 : subtitlesHeight(size, subtitles.words)
      layers.push(textsLayer(placed.shown, size, letter, ruler, texts?.box, taken))
    }
    mkdirSync(join(job, FONTS_FOLDER), { recursive: true })
    copyFileSync(letter.file, join(job, FONTS_FOLDER, basename(letter.file)))
    writeFileSync(join(job, SUBTITLES_FILE), subtitlesDocument(size, layers))
    return { letter: letter.family, withoutEmoji, texts: placed }
  }

  function prepare(
    root: string,
    project: string,
    { gsap }: VideoTools,
    composition: VideoComposition,
    { clientId, javascript }: VideoRequest,
  ) {
    mkdirSync(project, { recursive: true })
    const files = [
      ...composition.fonts,
      ...(javascript === undefined ? [] : [{ path: GSAP_FILE, file: gsap }]),
      ...composition.images.map((id) => ({
        path: imagePath(id),
        file: join(root, mediaPath({ clientId, id, mime: "image/png" })),
      })),
    ]
    for (const { path, file } of files) {
      const target = join(project, path)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(file, target)
    }
    writeFileSync(join(project, "index.html"), composition.document)
  }

  async function measuredGain(job: string): Promise<number> {
    return gainOf(await readFile(join(job, LOUDNESS_FILE), "utf8"))
  }

  async function measurePauses(
    media: MediaWork,
    job: string,
    inputs: readonly ClipInput[],
    rhythm: Rhythm | undefined,
    transcripts: readonly (Transcript | undefined)[],
    named: readonly (readonly NamedWords[])[],
  ): Promise<readonly Pauses[]> {
    const measured: Pauses[] = []
    for (const [at, clip] of inputs.entries()) {
      const range = askedRange(clip, at)
      const sure = (named[at] ?? []).filter(({ guessed }) => !guessed)
      const gone = new Set(sure.flatMap(({ words }) => words))
      if (!clip.source.sound || (rhythm === undefined && gone.size === 0)) {
        measured.push(NO_VOICE)
        continue
      }
      await media.run(levelsArgs(clip.path, range), undefined, job)
      const report = await readFile(join(job, LEVELS_FILE), "utf8")
      measured.push(pausesIn(report, range, rhythm, transcripts[at], gone))
    }
    return measured
  }

  async function cutClips(
    root: string,
    job: string,
    project: string,
    { clips }: VideoComposition,
    clientId: string,
    signal: AbortSignal,
    onPercent: (percent: number) => void,
  ): Promise<{ readonly heard: readonly HeardClip[]; readonly moving: readonly StillPart[] }> {
    if (clips.length === 0) return { heard: [], moving: [] }
    mkdirSync(join(project, "assets"), { recursive: true })
    return converter.work(signal, async (media) => {
      const heard = []
      const moving: StillPart[] = []
      for (const [at, clip] of clips.entries()) {
        onPercent(Math.floor((at / clips.length) * 100))
        const video = requireClip(clientId, clip)
        const path = fileOf(root, clientId, clip.videoId)
        const source = await media.probe(path)
        const file = join(project, clip.file)
        await media.run(clipArgs({ video, path, source }, clip, file))
        const report = await media
          .run(stillArgs(file), undefined, job)
          .then(() => readFile(join(job, STILL_FILE), "utf8"))
          .catch(() => undefined)
        if (report !== undefined) moving.push(...movingParts(report, clip))
        if (clip.sound && source.sound) {
          await media.run(loudnessArgs({ ...clip, path }), undefined, job)
          heard.push({ ...clip, path, gain: await measuredGain(job) })
        }
      }
      return { heard, moving }
    })
  }

  async function make(
    root: string,
    tools: VideoTools,
    composition: VideoComposition,
    request: VideoRequest,
    signal: AbortSignal,
    onProgress: Parameters<RenderVideo>[2],
  ): Promise<PieceMediaFile> {
    signal.throwIfAborted()
    const { clientId, html, css, javascript, seconds } = request
    const music = trackOf(root, clientId, request.music)
    const id = randomUUID()
    const job = join(root, JOBS_DIR, id)
    const project = join(job, "project")
    try {
      prepare(root, project, tools, composition, request)
      const { heard, moving } = await cutClips(
        root,
        job,
        project,
        composition,
        clientId,
        signal,
        (percent) => onProgress("editing", percent),
      )
      const picture = await render(
        { job, project, tools, scripted: javascript !== undefined },
        signal,
        onProgress,
      )
      const output = heard.length + (music ? 1 : 0) === 0 ? picture : join(job, "sound.mp4")
      if (output !== picture) {
        onProgress("editing", 99)
        await converter.work(signal, async (media) => {
          await media.run(mixArgs(heard, music, seconds), undefined, job)
          await media.run(soundArgs(picture, await measuredGain(job), output), undefined, job)
        })
      }
      const data = readFileSync(output)
      const info = mp4Info(data)
      if (
        info?.width !== VIDEO_SIZE.width ||
        info.height !== VIDEO_SIZE.height ||
        Math.abs(info.durationMs - seconds * 1000) > MAX_DRIFT_MS
      ) {
        throw new AgentToolError(
          "invalid_video",
          "El vídeo salió incompleto o con otro tamaño, así que no se guardó. Inténtalo de nuevo.",
        )
      }
      signal.throwIfAborted()
      const source = { html, css, javascript, ...VIDEO_SIZE, seconds, music: chosen(request.music) }
      if (!storeDesigned(root, { clientId, id, mime: MIME }, data, source)) {
        throw new AgentToolError("not_saved", "El vídeo no se pudo guardar en el disco.")
      }
      if (moving.length > 0) clipMotion.set(id, moving)
      return { id, type: "video", mime: MIME, ...info }
    } finally {
      await removeJob(job)
    }
  }

  function find(clientId: string, id: unknown): PieceMediaFile | undefined {
    if (dir === undefined || !isMediaId(id)) return undefined
    try {
      const info = mp4FileInfo(fileOf(dir, clientId, id))
      return info === undefined ? undefined : { id, type: "video", mime: MIME, ...info }
    } catch {
      return undefined
    }
  }

  function requireClip(clientId: string, { videoId, start, seconds }: PlacedClip): PieceMediaFile {
    const video = find(clientId, videoId)
    if (video === undefined) {
      throw new AgentToolError(
        "unknown_media",
        `El vídeo ${videoId} no está entre los de este cliente. Si se borró, hay que añadirlo otra vez o usar otro.`,
        "html",
      )
    }
    const length = Math.floor((video.durationMs ?? 0) / 10) / 100
    if (start + seconds > length + CLIP_DRIFT) {
      throw new AgentToolError(
        "malformed_request",
        `El vídeo ${videoId} dura ${length} s y se pide hasta el segundo ${start + seconds}.`,
        "html",
      )
    }
    return video
  }

  return {
    suite,
    status: () => ({ ...suite.status(), jobs: [...jobs.values()] }),
    find,
    async create(request, cancelled) {
      if (dir === undefined) {
        throw noFolder()
      }
      const { clientId, pieceId } = request
      const fonts = pageFonts(brand.ownFonts(clientId), bundledFonts())
      const composition = composeVideo(request, fonts)
      const missing = composition.images.find((id) => images.find(clientId, id) === undefined)
      if (missing !== undefined) {
        throw new AgentToolError(
          "unknown_media",
          `La imagen ${missing} no está entre las de este cliente.`,
          "html",
        )
      }
      for (const clip of composition.clips) requireClip(clientId, clip)
      if ([...jobs.values()].some((job) => job.pieceId === pieceId)) {
        throw new AgentToolError("video_running", "Ya se está creando un vídeo para esta pieza.")
      }
      const tools = suite.tools()
      const signal = AbortSignal.any([cancelled, closing.signal])
      const key = Symbol(pieceId)
      jobs.set(key, { pieceId, stage: "waiting", percent: 0 })
      const leaveQueue = () => {
        if (jobs.get(key)?.stage === "waiting") jobs.delete(key)
      }
      signal.addEventListener("abort", leaveQueue, { once: true })
      const work = last
        .then(() =>
          make(dir, tools, composition, request, signal, (stage, percent) => {
            jobs.set(key, { pieceId, stage, percent })
          }),
        )
        .finally(() => jobs.delete(key))
      last = work.catch(() => undefined)
      return unlessAborted(work, signal)
    },
    still(clientId, { id, durationMs = 0 }, cancelled) {
      if (dir === undefined) return Promise.resolve(undefined)
      const signal = AbortSignal.any([
        cancelled,
        closing.signal,
        AbortSignal.timeout(STILL_TIMEOUT_MS),
      ])
      const moving = clipMotion.get(id) ?? []
      clipMotion.delete(id)
      const work = converter.work(signal, async (media) => {
        await ready
        const job = join(dir, JOBS_DIR, randomUUID())
        mkdirSync(job, { recursive: true })
        try {
          await media.run(stillArgs(fileOf(dir, clientId, id)), undefined, job)
          const report = await readFile(join(job, STILL_FILE), "utf8")
          return deadParts(stillParts(report, Math.round(durationMs / 10) / 100), moving)
        } finally {
          await removeJob(job)
        }
      })
      return track(work, signal).catch(() => undefined)
    },
    look({ clientId, video, start, end }, cancelled) {
      if (dir === undefined) throw noFolder()
      const signal = AbortSignal.any([cancelled, closing.signal])
      const path = fileOf(dir, clientId, video.id)
      const work = converter.work(signal, async (media) => {
        await ready
        const source = await media.probe(path)
        const frames = sheetTimes(source.seconds, start, end)
        const job = join(dir, JOBS_DIR, randomUUID())
        const sheet = join(job, "frames.jpg")
        mkdirSync(job, { recursive: true })
        try {
          await media.run(sheetArgs(path, sheet, source, frames))
          const { seconds, sound } = source
          const { size } = await stat(path)
          return { seconds, sound, bytes: size, frames, preview: await readFile(sheet) }
        } finally {
          await removeJob(job)
        }
      })
      return track(work, signal)
    },
    edit(request, cancelled) {
      if (dir === undefined) throw noFolder()
      const { clientId, name, clips, subtitles, silences, removeWords = [], shots = [] } = request
      const letter = letterOf(request)
      const cutting = silences !== undefined || removeWords.length > 0
      const transcripts = subtitles === undefined && !cutting ? [] : transcriptsOf(dir, request)
      const named = namedInClips(
        clips.map(({ video }) => video.id),
        transcripts,
        removeWords,
      )
      const music = trackOf(dir, clientId, request.music)
      const job = join(dir, JOBS_DIR, randomUUID())
      const videoId = clips[0]?.video.id ?? ""
      const signal = AbortSignal.any([cancelled, closing.signal])
      const key = Symbol(videoId)
      jobs.set(key, { videoId, stage: "waiting", percent: 0 })
      signal.addEventListener("abort", () => jobs.delete(key), { once: true })
      let bytes = 0
      let cutSilences: CutSilences | undefined
      let cutWords: CutWords | undefined
      let drawing: Drawing | undefined
      let moves: PlacedMoves | undefined
      const work = library
        .made(clientId, name, sourcesOf(request), (output) =>
          converter.work(signal, async (media) => {
            const inputs: ClipInput[] = []
            for (const clip of clips) {
              const path = fileOf(dir, clientId, clip.video.id)
              inputs.push({ ...clip, path, source: await media.probe(path) })
            }
            const over: ShotInput[] = []
            for (const shot of shots) {
              const path = join(dir, mediaPath({ clientId, ...shot.media }))
              const source = shot.media.type === "video" ? await media.probe(path) : undefined
              over.push({ ...shot, path, source })
            }
            const silent = inputs.findIndex(
              ({ source }, at) => source.sound && transcripts[at] === undefined,
            )
            if (subtitles !== undefined && silent !== -1) {
              throw new AgentToolError(
                "not_transcribed",
                "Falta escuchar este vídeo con transcribe_video antes de subtitularlo.",
                `clips[${silent}].videoId`,
              )
            }
            await ready
            mkdirSync(job, { recursive: true })
            const show = (percent: number) => {
              if (!signal.aborted) jobs.set(key, { videoId, stage: "editing", percent })
            }
            show(0)
            const pauses = cutting
              ? await measurePauses(media, job, inputs, silences, transcripts, named)
              : []
            const cuts = longestCuts(pauses.map((found) => found.cuts))
            const plan = planEdit(
              inputs.map((input, at) => ({ ...input, cuts: cuts[at] })),
              request,
              output,
              { subtitles: letter !== undefined, music, shots: over },
            )
            const { args, graph, seconds, maxBytes } = plan
            moves = plan.moves
            if (graph !== undefined) writeFileSync(join(job, GRAPH_FILE), graph)
            if (silences !== undefined) {
              const removed = plan.ranges
                .flatMap((range) => range.cuts)
                .filter(({ words }) => words === undefined)
              cutSilences = {
                removed: removed.length,
                seconds: secondsOf(removed),
                whole: inputs.flatMap(({ source: { sound } }, clip) =>
                  pauses[clip]?.voice === false ? [{ clip, sound }] : [],
                ),
              }
            }
            if (removeWords.length > 0) cutWords = wordsCut(plan, named)
            if (letter !== undefined) {
              drawing = writeDrawing(job, plan, transcripts, letter, request)
            }
            await media.run(
              args,
              (done) => show(Math.min(99, Math.floor((done / seconds) * 100))),
              job,
            )
            const made = mp4FileInfo(output)
            bytes = (await stat(output)).size
            if (
              made === undefined ||
              Math.abs(made.durationMs - seconds * 1000) > MAX_DRIFT_MS ||
              bytes > maxBytes
            ) {
              throw new AgentToolError(
                "invalid_video",
                "El vídeo salió incompleto o pesa demasiado, así que no se guardó. Prueba con un vídeo más corto o con otro peso.",
              )
            }
            signal.throwIfAborted()
          }),
        )
        .then(({ file, ...entry }) => {
          if (file.type === "audio") throw noFolder()
          return {
            entry: { ...entry, file },
            file,
            bytes,
            drawing,
            silences: cutSilences,
            words: cutWords,
            moves,
          }
        })
        .finally(async () => {
          jobs.delete(key)
          await removeJob(job)
        })
      return track(work, signal)
    },
    listen({ clientId, video, language }, cancelled) {
      if (dir === undefined) throw noFolder()
      const known = language === undefined ? readTranscript(dir, clientId, video.id) : undefined
      if (known !== undefined) return Promise.resolve(known)
      const tools = suite.speechTools()
      const signal = AbortSignal.any([cancelled, closing.signal])
      const videoId = video.id
      const key = Symbol(videoId)
      const path = fileOf(dir, clientId, videoId)
      jobs.set(key, { videoId, stage: "waiting", percent: 0 })
      signal.addEventListener("abort", () => jobs.delete(key), { once: true })
      const work = converter
        .work(signal, async (media) => {
          await ready
          const { sound } = await media.probe(path)
          if (!sound) {
            throw new AgentToolError(
              "no_sound",
              "Este vídeo no tiene sonido, así que no hay nada que escuchar.",
              "videoId",
            )
          }
          const show = (percent: number) => {
            if (!signal.aborted) jobs.set(key, { videoId, stage: "listening", percent })
          }
          show(0)
          const job = join(dir, JOBS_DIR, randomUUID())
          mkdirSync(job, { recursive: true })
          try {
            await media.run([
              ...[...WRITE, ...videoInput(path), "-map", "0:a:0", "-vn", ...NO_METADATA],
              ...["-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "16000"],
              ...["-c:a", "pcm_s16le", "-f", "wav", `file:${join(job, HEARD_FILE)}`],
            ])
            const args = listenArgs(tools, job, language ?? "auto", clientName(clientId))
            writeFileSync(join(job, ARGS_FILE), args.join("\n"))
            await media.listen(tools.cli, [`@${ARGS_FILE}`], job, (percent) =>
              show(Math.min(99, percent)),
            )
            signal.throwIfAborted()
            const report: unknown = JSON.parse(await readFile(join(job, SPEECH_FILE), "utf8"))
            const transcript = transcriptOf(report)
            if (!existsSync(path) || !writeTranscript(dir, clientId, videoId, transcript)) {
              throw new AgentToolError("not_saved", "El texto no se pudo guardar en el disco.")
            }
            return transcript
          } finally {
            await removeJob(job)
          }
        })
        .finally(() => jobs.delete(key))
      return track(work, signal)
    },
    clientName,
    correct(clientId, { id }, corrections) {
      if (dir === undefined) throw noFolder()
      const known = readTranscript(dir, clientId, id)
      if (known === undefined) {
        throw new AgentToolError(
          "not_transcribed",
          "Este vídeo todavía no se ha escuchado. Usa antes transcribe_video.",
          "videoId",
        )
      }
      const wrong = corrections.findIndex(({ line }) => known.lines[line - 1] === undefined)
      if (wrong !== -1) {
        throw new AgentToolError(
          "malformed_request",
          `Esta línea no existe. El vídeo tiene ${known.lines.length}.`,
          `corrections[${wrong}].line`,
        )
      }
      const transcript = corrected(known, corrections)
      if (!writeTranscript(dir, clientId, id, transcript)) {
        throw new AgentToolError("not_saved", "La corrección no se pudo guardar en el disco.")
      }
      return transcript
    },
    async close() {
      closing.abort(new AgentToolError("cancelled", "Aivora se está cerrando."))
      await suite.cancel()
      await last
      await Promise.all(converting)
    },
  }
}
