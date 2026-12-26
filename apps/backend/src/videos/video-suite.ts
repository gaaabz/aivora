import { existsSync } from "node:fs"
import { join } from "node:path"
import type { InstallablePart, SuitePart, VideoDownload, VideoStatus } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import {
  type Artifact,
  type Extract,
  extractWithTar,
  installArtifacts,
  installFailure,
  isInstalled,
} from "../managed-install.ts"
import { RELEASE_REDIRECT_HOSTS } from "../memory/engram-release.ts"
import browserPins from "./browser-suite.json" with { type: "json" }
import ffmpegPins from "./ffmpeg-suite.json" with { type: "json" }
import speechPins from "./speech-suite.json" with { type: "json" }
import pins from "./video-suite.json" with { type: "json" }

export interface DesignFont extends Artifact {
  readonly file: string
  readonly family: string
  readonly weight: string
  readonly style: string
}

export interface BrowserPins {
  readonly version: string
  readonly installedBytes: number
  readonly chromeVersion: string
  readonly chrome: Artifact
  readonly fonts: readonly DesignFont[]
  readonly licenses: readonly Artifact[]
}

export interface FfmpegPins {
  readonly version: string
  readonly installedBytes: number
  readonly license: string
  readonly author: string
  readonly sourceCode: string
  readonly archive: Artifact
}

interface CreditedArtifact extends Artifact {
  readonly author: string
  readonly sourceCode: string
}

export interface SpeechPins {
  readonly version: string
  readonly installedBytes: number
  readonly license: string
  readonly engine: CreditedArtifact
  readonly model: CreditedArtifact
  readonly detector: CreditedArtifact
  readonly font: CreditedArtifact
  readonly fontLicense: Artifact
}

export interface SuitePins {
  readonly version: string
  readonly installedBytes: number
  readonly browser: BrowserPins
  readonly ffmpeg: FfmpegPins
  readonly speech: SpeechPins
  readonly packages: readonly Artifact[]
}

export const VIDEO_SUITE: SuitePins = {
  ...pins,
  browser: browserPins,
  ffmpeg: ffmpegPins,
  speech: speechPins,
}

export interface VideoTools {
  readonly cli: string
  readonly gsap: string
  readonly browser: string
  readonly ffmpeg: string
  readonly ffprobe: string
}

export interface DesignTools {
  readonly browser: string
  readonly fonts: string
}

export type FfmpegTools = Pick<VideoTools, "ffmpeg" | "ffprobe">

export interface SpeechTools {
  readonly cli: string
  readonly model: string
  readonly detector: string
  readonly font: string
}

export class MissingPartError extends AgentToolError {
  readonly part: SuitePart

  constructor(code: string, part: SuitePart, message: string) {
    super(code, message)
    this.part = part
  }
}

export interface VideoSuite {
  readonly version: string
  status(): Omit<VideoStatus, "jobs">
  install(part: SuitePart): boolean
  cancel(): Promise<void>
  tools(): VideoTools
  designTools(): DesignTools
  ffmpegTools(): FfmpegTools | undefined
  speechTools(): SpeechTools
}

export interface VideoSuiteOptions {
  readonly dir?: string
  readonly pins?: SuitePins
  readonly env?: Record<string, string | undefined>
  readonly fetch?: typeof fetch
  readonly extract?: Extract
  readonly supported?: boolean
}

type VideoPiece = "browser" | "engine" | "ffmpeg" | "speech"

interface Step {
  readonly target: string
  readonly version: string
  readonly artifacts: readonly Artifact[]
  readonly redirectHosts?: readonly string[]
  readonly extract?: Extract
  readonly bytes: number
}

const GSAP = "dist/vendor/npm/gsap@3.15.0/dist/gsap.min.js"
const EXECUTABLE = "chrome-headless-shell.exe"
const MODEL_HOST = ".hf.co"
const RUNTIME = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "vcomp140.dll"]
const NO_RUNTIME =
  "Falta un componente gratuito de Microsoft que usa el motor de voz: Visual C++ para x64. Instálalo desde https://aka.ms/vs/17/release/vc_redist.x64.exe y vuelve a intentarlo."

function sizeOf(artifacts: readonly Artifact[]): number {
  return artifacts.reduce((sum, { bytes }) => sum + bytes, 0)
}

export function createVideoSuite(options: VideoSuiteOptions): VideoSuite {
  const { version, installedBytes, browser, ffmpeg, speech, packages } = options.pins ?? VIDEO_SUITE
  const env = options.env ?? process.env
  const doFetch = options.fetch ?? fetch
  const extract =
    options.extract ?? extractWithTar(env, ["--strip-components=1", "--exclude=*/bin/ffplay.exe"])
  const extractSpeech =
    options.extract ??
    extractWithTar(env, [
      "--strip-components=1",
      "*/whisper-cli.exe",
      "*/whisper.dll",
      "*/ggml*.dll",
    ])
  const supported = options.supported ?? (process.platform === "win32" && process.arch === "x64")
  const suites = options.dir === undefined ? undefined : join(options.dir, "suites")
  const home = suites === undefined ? undefined : join(suites, "video", version)
  const browserHome = suites === undefined ? undefined : join(suites, "browser", browser.version)
  const ffmpegHome = suites === undefined ? undefined : join(suites, "ffmpeg", ffmpeg.version)
  const speechHome = suites === undefined ? undefined : join(suites, "speech", speech.version)
  const browserFiles = [browser.chrome, ...browser.fonts, ...browser.licenses]
  const engine = packages.find(({ path }) => path === "node_modules/hyperframes")?.bytes ?? 0
  const browserDownloads: readonly VideoDownload[] = [
    {
      name: `Chrome Headless Shell ${browser.chromeVersion}`,
      source: "storage.googleapis.com",
      bytes: browser.chrome.bytes,
    },
    {
      name: `${new Set(browser.fonts.map(({ family }) => family)).size} tipos de letra libres`,
      source: "raw.githubusercontent.com",
      bytes: sizeOf(browserFiles) - browser.chrome.bytes,
    },
  ]
  const videoDownloads: readonly VideoDownload[] = [
    { name: `HyperFrames ${version}`, source: "registry.npmjs.org", bytes: engine },
    {
      name: `${packages.length - 1} dependencias de HyperFrames`,
      source: "registry.npmjs.org",
      bytes: sizeOf(packages) - engine,
    },
  ]
  const ffmpegDownload: VideoDownload = {
    name: `FFmpeg y FFprobe ${ffmpeg.version}`,
    source: "github.com/GyanD/codexffmpeg",
    bytes: ffmpeg.archive.bytes,
    legal: { license: ffmpeg.license, author: ffmpeg.author, sourceCode: ffmpeg.sourceCode },
  }
  const speechDownloads: readonly VideoDownload[] = [
    {
      ...speech.engine,
      name: `Motor de voz whisper.cpp ${speech.version}`,
      source: "github.com/ggml-org/whisper.cpp",
      license: speech.license,
    },
    {
      ...speech.model,
      name: "Modelo de voz Whisper small, en varios idiomas",
      source: "huggingface.co/ggerganov/whisper.cpp",
      license: speech.license,
    },
    {
      ...speech.detector,
      name: "Detector de voz Silero",
      source: "huggingface.co/ggml-org/whisper-vad",
      license: speech.license,
    },
    {
      ...speech.font,
      name: "Tipo de letra Montserrat",
      source: "raw.githubusercontent.com",
      license: "OFL 1.1",
    },
  ].map(({ name, source, bytes, license, author, sourceCode }) => ({
    name,
    source,
    bytes,
    legal: { license, author, sourceCode },
  }))
  let failure: { readonly part: SuitePart; readonly message: string } | undefined
  const pieces: Record<VideoPiece, Pick<InstallablePart, "downloads" | "installedBytes">> = {
    browser: { downloads: browserDownloads, installedBytes: browser.installedBytes },
    engine: { downloads: videoDownloads, installedBytes },
    ffmpeg: { downloads: [ffmpegDownload], installedBytes: ffmpeg.installedBytes },
    speech: {
      downloads: speechDownloads,
      installedBytes: speech.installedBytes,
    },
  }
  let percent = 0
  let running:
    | { readonly part: SuitePart; readonly stop: AbortController; readonly done: Promise<void> }
    | undefined

  function browserPath(): string | undefined {
    if (home === undefined || browserHome === undefined) return undefined
    if (isInstalled(browserHome)) return join(browserHome, browser.chrome.path, EXECUTABLE)
    const earlier = join(home, browser.chrome.path, EXECUTABLE)
    return isInstalled(home) && existsSync(earlier) ? earlier : undefined
  }

  function installed(part: SuitePart): boolean {
    if (browserHome === undefined) return false
    if (part === "browser") return isInstalled(browserHome)
    if (part === "speech") return missingForSpeech().length === 0
    return part === "ffmpeg" ? !missing().includes("ffmpeg") : missing().length === 0
  }

  function missingForSpeech(): readonly VideoPiece[] {
    return [
      ...(speechHome === undefined || !isInstalled(speechHome) ? (["speech"] as const) : []),
      ...missing().filter((piece) => piece === "ffmpeg"),
    ]
  }

  function speechPart(): Pick<InstallablePart, "downloads" | "installedBytes"> {
    const lacking = missingForSpeech()
    return totalOf(lacking.length === 0 ? ["speech"] : lacking)
  }

  function totalOf(shown: readonly VideoPiece[]) {
    return {
      downloads: shown.flatMap((piece) => pieces[piece].downloads),
      installedBytes: shown.reduce((sum, piece) => sum + pieces[piece].installedBytes, 0),
    }
  }

  function missing(): readonly VideoPiece[] {
    return [
      ...(browserPath() === undefined ? (["browser"] as const) : []),
      ...(home === undefined || !isInstalled(home) ? (["engine"] as const) : []),
      ...(ffmpegHome === undefined || !isInstalled(ffmpegHome) ? (["ffmpeg"] as const) : []),
    ]
  }

  function videoPart(): Pick<VideoStatus, "partial" | "downloads" | "installedBytes"> {
    const lacking = missing()
    const shown = lacking.length === 0 ? (["engine", "ffmpeg"] as const) : lacking
    return {
      partial: lacking.length > 0 && !(lacking.includes("engine") && lacking.includes("ffmpeg")),
      ...totalOf(shown),
    }
  }

  function stateOf(part: SuitePart): InstallablePart["install"] {
    if (installed(part)) return { state: "installed" }
    if (running?.part === part) return { state: "installing", percent }
    return failure?.part === part
      ? { state: "failed", message: failure.message }
      : { state: "absent" }
  }

  function stepsFor(part: SuitePart): readonly Step[] {
    if (
      home === undefined ||
      browserHome === undefined ||
      ffmpegHome === undefined ||
      speechHome === undefined
    ) {
      return []
    }
    const lacking = part === "video" ? missing() : part === "speech" ? missingForSpeech() : [part]
    return [
      ...(lacking.includes("browser")
        ? [{ target: browserHome, version: browser.version, artifacts: browserFiles }]
        : []),
      ...(lacking.includes("engine") ? [{ target: home, version, artifacts: packages }] : []),
      ...(lacking.includes("ffmpeg")
        ? [
            {
              target: ffmpegHome,
              version: ffmpeg.version,
              artifacts: [ffmpeg.archive],
              redirectHosts: RELEASE_REDIRECT_HOSTS,
            },
          ]
        : []),
      ...(lacking.includes("speech")
        ? [
            {
              target: speechHome,
              version: speech.version,
              artifacts: [
                speech.engine,
                speech.model,
                speech.detector,
                speech.font,
                speech.fontLicense,
              ],
              redirectHosts: [...RELEASE_REDIRECT_HOSTS, MODEL_HOST],
              extract: extractSpeech,
            },
          ]
        : []),
    ].map((step) => ({ ...step, bytes: sizeOf(step.artifacts) }))
  }

  async function run(steps: readonly Step[], signal: AbortSignal): Promise<void> {
    const total = steps.reduce((sum, { bytes }) => sum + bytes, 0)
    let before = 0
    for (const { bytes, ...step } of steps) {
      await installArtifacts({
        extract,
        ...step,
        fetch: doFetch,
        signal,
        onPercent: (done) => {
          percent = Math.floor(((before + (bytes * done) / 100) / total) * 100)
        },
      })
      before += bytes
    }
  }

  function ffmpegTools(): FfmpegTools | undefined {
    if (!supported || ffmpegHome === undefined || !isInstalled(ffmpegHome)) return undefined
    return {
      ffmpeg: join(ffmpegHome, "bin", "ffmpeg.exe"),
      ffprobe: join(ffmpegHome, "bin", "ffprobe.exe"),
    }
  }

  function lacksRuntime(): boolean {
    const system = join(env.SystemRoot ?? "C:\\Windows", "System32")
    return RUNTIME.some((file) => !existsSync(join(system, file)))
  }

  function requireSupport(what: string): void {
    if (supported) return
    throw new AgentToolError(
      "video_unsupported",
      `Aivora solo puede crear ${what} en Windows de 64 bits.`,
    )
  }

  return {
    version,
    status: () => ({
      supported,
      install: stateOf("video"),
      ...videoPart(),
      browser: {
        install: stateOf("browser"),
        downloads: browserDownloads,
        installedBytes: browser.installedBytes,
      },
      ffmpeg: { install: stateOf("ffmpeg"), ...pieces.ffmpeg },
      speech: { install: stateOf("speech"), ...speechPart() },
    }),
    install(part) {
      if (home === undefined || !supported || running !== undefined || installed(part)) return false
      if (part === "speech" && lacksRuntime()) {
        failure = { part, message: NO_RUNTIME }
        return false
      }
      const stop = new AbortController()
      failure = undefined
      percent = 0
      const done = run(stepsFor(part), stop.signal)
        .catch((error: unknown) => {
          if (!stop.signal.aborted) failure = { part, message: installFailure(error) }
        })
        .finally(() => {
          running = undefined
        })
      running = { part, stop, done }
      return true
    },
    async cancel() {
      running?.stop.abort()
      await running?.done
    },
    tools() {
      requireSupport("vídeos")
      const chrome = browserPath()
      const ffmpegs = ffmpegTools()
      if (
        home === undefined ||
        ffmpegs === undefined ||
        chrome === undefined ||
        !installed("video")
      ) {
        const { partial, downloads } = videoPart()
        const lacking = partial
          ? `una parte de las herramientas de vídeo (${downloads.map(({ name }) => name).join(", ")})`
          : "las herramientas de vídeo"
        throw new MissingPartError("video_suite_missing", "video", `Falta instalar ${lacking}.`)
      }
      return {
        cli: join(home, "node_modules", "hyperframes", "bin", "hyperframes.mjs"),
        gsap: join(home, "node_modules", "hyperframes", GSAP),
        browser: chrome,
        ...ffmpegs,
      }
    },
    ffmpegTools,
    speechTools() {
      requireSupport("subtítulos")
      if (speechHome === undefined || !installed("speech")) {
        throw new MissingPartError("speech_missing", "speech", "Falta instalar el motor de voz.")
      }
      return {
        cli: join(speechHome, "whisper-cli.exe"),
        model: join(speechHome, speech.model.path, speech.model.file ?? ""),
        detector: join(speechHome, speech.detector.path, speech.detector.file ?? ""),
        font: join(speechHome, speech.font.path, speech.font.file ?? ""),
      }
    },
    designTools() {
      requireSupport("imágenes diseñadas")
      if (browserHome === undefined || !installed("browser")) {
        throw new MissingPartError(
          "browser_missing",
          "browser",
          "Falta instalar el navegador que crea las imágenes diseñadas.",
        )
      }
      return {
        browser: join(browserHome, browser.chrome.path, EXECUTABLE),
        fonts: join(browserHome, "fonts"),
      }
    },
  }
}
