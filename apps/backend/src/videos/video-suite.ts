import { existsSync } from "node:fs"
import { release } from "node:os"
import { join } from "node:path"
import {
  type InstallablePart,
  PART_SYSTEMS,
  type SuitePart,
  type VideoDownload,
  type VideoStatus,
} from "@aivora/contracts"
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

export type Builds<T> = Readonly<Partial<Record<string, T>>>

export interface BrowserBuild {
  readonly version: string
  readonly installedBytes: number
  readonly chrome: Artifact
}

export interface BrowserPins {
  readonly chromeVersion: string
  readonly builds: Builds<BrowserBuild>
  readonly fonts: readonly DesignFont[]
  readonly licenses: readonly Artifact[]
}

export interface FfmpegBuild {
  readonly version: string
  readonly installedBytes: number
  readonly source: string
  readonly license: string
  readonly author: string
  readonly sourceCode: string
  readonly archives: readonly Artifact[]
}

export interface FfmpegPins {
  readonly ffmpegVersion: string
  readonly builds: Builds<FfmpegBuild>
}

interface CreditedArtifact extends Artifact {
  readonly author: string
  readonly sourceCode: string
}

export interface SpeechBuild {
  readonly version: string
  readonly installedBytes: number
  readonly source: string
  readonly engine: CreditedArtifact
}

export interface SpeechPins {
  readonly version: string
  readonly license: string
  readonly builds: Builds<SpeechBuild>
  readonly model: CreditedArtifact
  readonly detector: CreditedArtifact
  readonly font: CreditedArtifact
  readonly fontLicense: Artifact
}

export interface SuitePins {
  readonly version: string
  readonly builds: Builds<{
    readonly version: string
    readonly installedBytes: number
    readonly packages: readonly Artifact[]
  }>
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
  readonly system?: string | undefined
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
const FIRST_DARWIN = 22
const MODEL_HOST = ".hf.co"
const RUNTIME = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "vcomp140.dll"]
const NO_RUNTIME =
  "Falta un componente gratuito de Microsoft que usa el motor de voz: Visual C++ para x64. Instálalo desde https://aka.ms/vs/17/release/vc_redist.x64.exe y vuelve a intentarlo."

function sizeOf(artifacts: readonly Artifact[]): number {
  return artifacts.reduce((sum, { bytes }) => sum + bytes, 0)
}

function speechDownloads(
  speech: SpeechPins,
  { source, engine }: SpeechBuild,
): readonly VideoDownload[] {
  return [
    {
      ...engine,
      name: `Motor de voz whisper.cpp ${speech.version}`,
      source,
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
}

export function systemOf(platform: string, arch: string, kernel: string): string | undefined {
  return platform === "darwin" && Number.parseInt(kernel, 10) < FIRST_DARWIN
    ? undefined
    : `${platform}-${arch}`
}

export function createVideoSuite(options: VideoSuiteOptions): VideoSuite {
  const { version, builds, browser, ffmpeg, speech, packages } = options.pins ?? VIDEO_SUITE
  const system = options.system ?? systemOf(process.platform, process.arch, release()) ?? ""
  const engineBuild = builds[system]
  const browserBuild = browser.builds[system]
  const ffmpegBuild = ffmpeg.builds[system]
  const speechBuild = speech.builds[system]
  const supports: Readonly<Record<SuitePart, boolean>> = {
    browser: browserBuild !== undefined,
    ffmpeg: ffmpegBuild !== undefined,
    video: ![browserBuild, engineBuild, ffmpegBuild].includes(undefined),
    speech: ![speechBuild, ffmpegBuild].includes(undefined),
  }
  const windows = system.startsWith("win32")
  const program = (name: string): string => (windows ? `${name}.exe` : name)
  const executable = program("chrome-headless-shell")
  const env = options.env ?? process.env
  const doFetch = options.fetch ?? fetch
  const extract =
    options.extract ?? extractWithTar(env, ["--strip-components=1", "--exclude=*/bin/ffplay.exe"])
  const extractFfmpeg = windows ? extract : (options.extract ?? extractWithTar(env))
  const extractSpeech =
    options.extract ??
    extractWithTar(
      env,
      windows ? ["--strip-components=1", "*/whisper-cli.exe", "*/whisper.dll", "*/ggml*.dll"] : [],
    )
  const suites = options.dir === undefined ? undefined : join(options.dir, "suites")
  const home =
    suites === undefined ? undefined : join(suites, "video", engineBuild?.version ?? version)
  const browserHome =
    suites === undefined || browserBuild === undefined
      ? undefined
      : join(suites, "browser", browserBuild.version)
  const ffmpegHome =
    suites === undefined || ffmpegBuild === undefined
      ? undefined
      : join(suites, "ffmpeg", ffmpegBuild.version)
  const speechHome =
    suites === undefined || speechBuild === undefined
      ? undefined
      : join(suites, "speech", speechBuild.version)
  const letters = [...browser.fonts, ...browser.licenses]
  const enginePackages = [...packages, ...(engineBuild?.packages ?? [])]
  const engine = packages.find(({ path }) => path === "node_modules/hyperframes")?.bytes ?? 0
  const pieces: Record<VideoPiece, Pick<InstallablePart, "downloads" | "installedBytes">> = {
    browser: {
      downloads:
        browserBuild === undefined
          ? []
          : [
              {
                name: `Chrome Headless Shell ${browser.chromeVersion}`,
                source: "storage.googleapis.com",
                bytes: browserBuild.chrome.bytes,
              },
              {
                name: `${new Set(browser.fonts.map(({ family }) => family)).size} tipos de letra libres`,
                source: "raw.githubusercontent.com",
                bytes: sizeOf(letters),
              },
            ],
      installedBytes: browserBuild?.installedBytes ?? 0,
    },
    engine: {
      downloads:
        engineBuild === undefined
          ? []
          : [
              { name: `HyperFrames ${version}`, source: "registry.npmjs.org", bytes: engine },
              {
                name: `${enginePackages.length - 1} dependencias de HyperFrames`,
                source: "registry.npmjs.org",
                bytes: sizeOf(enginePackages) - engine,
              },
            ],
      installedBytes: engineBuild?.installedBytes ?? 0,
    },
    ffmpeg: {
      downloads:
        ffmpegBuild === undefined
          ? []
          : [
              {
                name: `FFmpeg y FFprobe ${ffmpeg.ffmpegVersion}`,
                source: ffmpegBuild.source,
                bytes: sizeOf(ffmpegBuild.archives),
                legal: {
                  license: ffmpegBuild.license,
                  author: ffmpegBuild.author,
                  sourceCode: ffmpegBuild.sourceCode,
                },
              },
            ],
      installedBytes: ffmpegBuild?.installedBytes ?? 0,
    },
    speech: {
      downloads: speechBuild === undefined ? [] : speechDownloads(speech, speechBuild),
      installedBytes: speechBuild?.installedBytes ?? 0,
    },
  }
  let failure: { readonly part: SuitePart; readonly message: string } | undefined
  let percent = 0
  let running:
    | { readonly part: SuitePart; readonly stop: AbortController; readonly done: Promise<void> }
    | undefined

  function browserPath(): string | undefined {
    if (home === undefined || browserHome === undefined || browserBuild === undefined) {
      return undefined
    }
    const { path } = browserBuild.chrome
    if (isInstalled(browserHome)) return join(browserHome, path, executable)
    const earlier = join(home, path, executable)
    return isInstalled(home) && existsSync(earlier) ? earlier : undefined
  }

  function installed(part: SuitePart): boolean {
    if (!supports[part]) return false
    if (part === "browser") return browserHome !== undefined && isInstalled(browserHome)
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
    if (!supports.speech) return totalOf([])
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
    if (running?.part === part) return { state: "installing", percent }
    if (installed(part)) return { state: "installed" }
    return failure?.part === part
      ? { state: "failed", message: failure.message }
      : { state: "absent" }
  }

  function stepsFor(part: SuitePart): readonly Step[] {
    const lacking = part === "video" ? missing() : part === "speech" ? missingForSpeech() : [part]
    return [
      ...(lacking.includes("browser") && browserHome !== undefined && browserBuild !== undefined
        ? [
            {
              target: browserHome,
              version: browserBuild.version,
              artifacts: [browserBuild.chrome, ...letters],
            },
          ]
        : []),
      ...(lacking.includes("engine") && home !== undefined && engineBuild !== undefined
        ? [{ target: home, version: engineBuild.version, artifacts: enginePackages }]
        : []),
      ...(lacking.includes("ffmpeg") && ffmpegHome !== undefined && ffmpegBuild !== undefined
        ? [
            {
              target: ffmpegHome,
              version: ffmpegBuild.version,
              artifacts: ffmpegBuild.archives,
              redirectHosts: RELEASE_REDIRECT_HOSTS,
              extract: extractFfmpeg,
            },
          ]
        : []),
      ...(lacking.includes("speech") && speechHome !== undefined && speechBuild !== undefined
        ? [
            {
              target: speechHome,
              version: speechBuild.version,
              artifacts: [
                speechBuild.engine,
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
    if (ffmpegHome === undefined || !isInstalled(ffmpegHome)) return undefined
    return {
      ffmpeg: join(ffmpegHome, "bin", program("ffmpeg")),
      ffprobe: join(ffmpegHome, "bin", program("ffprobe")),
    }
  }

  function lacksRuntime(): boolean {
    const folder = join(env.SystemRoot ?? "C:\\Windows", "System32")
    return windows && RUNTIME.some((file) => !existsSync(join(folder, file)))
  }

  function requireSupport(part: SuitePart, what: string): void {
    if (supports[part]) return
    throw new AgentToolError(
      "video_unsupported",
      `Aivora solo puede crear ${what} en ${PART_SYSTEMS[part]}.`,
    )
  }

  return {
    version,
    status: () => ({
      supported: supports.video,
      install: stateOf("video"),
      ...videoPart(),
      browser: {
        supported: supports.browser,
        install: stateOf("browser"),
        ...pieces.browser,
      },
      ffmpeg: { supported: supports.ffmpeg, install: stateOf("ffmpeg"), ...pieces.ffmpeg },
      speech: { supported: supports.speech, install: stateOf("speech"), ...speechPart() },
    }),
    install(part) {
      if (home === undefined || !supports[part] || running !== undefined || installed(part))
        return false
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
      requireSupport("video", "vídeos")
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
      requireSupport("speech", "subtítulos")
      if (speechHome === undefined || !installed("speech")) {
        throw new MissingPartError("speech_missing", "speech", "Falta instalar el motor de voz.")
      }
      return {
        cli: join(speechHome, program("whisper-cli")),
        model: join(speechHome, speech.model.path, speech.model.file ?? ""),
        detector: join(speechHome, speech.detector.path, speech.detector.file ?? ""),
        font: join(speechHome, speech.font.path, speech.font.file ?? ""),
      }
    },
    designTools() {
      requireSupport("browser", "imágenes diseñadas")
      const chrome = browserBuild?.chrome
      if (browserHome === undefined || chrome === undefined || !installed("browser")) {
        throw new MissingPartError(
          "browser_missing",
          "browser",
          "Falta instalar el navegador que crea las imágenes diseñadas.",
        )
      }
      return {
        browser: join(browserHome, chrome.path, executable),
        fonts: join(browserHome, "fonts"),
      }
    },
  }
}
