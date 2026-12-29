export const CREATE_VIDEO_TOOL = "create_video"
export const EDIT_VIDEO_TOOL = "edit_video"
export const VIEW_VIDEO_TOOL = "look_at_video"
export const TRANSCRIBE_VIDEO_TOOL = "transcribe_video"
export const CORRECT_TRANSCRIPT_TOOL = "correct_transcript"

export const VIDEO_SIZE = { width: 1080, height: 1920 } as const

export type VideoJobStage = "waiting" | "checking" | "rendering" | "editing" | "listening"

export interface VideoJob {
  readonly pieceId?: string
  readonly videoId?: string
  readonly stage: VideoJobStage
  readonly percent: number
}

export type VideoInstallState =
  | { readonly state: "absent" | "installed" }
  | { readonly state: "installing"; readonly percent: number }
  | { readonly state: "failed"; readonly message: string }

export interface VideoDownload {
  readonly name: string
  readonly source: string
  readonly bytes: number
  readonly legal?: {
    readonly license: string
    readonly author: string
    readonly sourceCode: string
  }
}

export interface InstallablePart {
  readonly supported: boolean
  readonly install: VideoInstallState
  readonly downloads: readonly VideoDownload[]
  readonly installedBytes: number
}

export interface VideoStatus extends InstallablePart {
  readonly partial: boolean
  readonly browser: InstallablePart
  readonly ffmpeg: InstallablePart
  readonly speech: InstallablePart
  readonly jobs: readonly VideoJob[]
}

export const SUITE_PARTS = ["video", "browser", "ffmpeg", "speech"] as const

export type SuitePart = (typeof SUITE_PARTS)[number]

export const PART_SYSTEMS: Readonly<Record<SuitePart, string>> = {
  video: "Windows de 64 bits y macOS 13 o posterior",
  browser: "Windows de 64 bits y macOS 13 o posterior",
  ffmpeg: "Windows de 64 bits y macOS 13 o posterior",
  speech: "Windows de 64 bits y macOS 13 o posterior",
}

export interface InstallRequest {
  readonly part: SuitePart
}

export function suitePart(
  status: Pick<VideoStatus, "browser" | "ffmpeg" | "speech"> & InstallablePart,
  part: SuitePart,
): InstallablePart {
  return part === "video" ? status : status[part]
}

export const VIDEO_SUITE_ACTIONS = [
  "install",
  "install_browser",
  "install_ffmpeg",
  "install_speech",
  "cancel",
] as const

export type VideoSuiteAction = (typeof VIDEO_SUITE_ACTIONS)[number]

export type VideoOutcome =
  | { readonly ok: true; readonly status: VideoStatus }
  | { readonly ok: false; readonly message: string }

export interface VideoBridge {
  videoStatus(): Promise<VideoOutcome>
  changeVideoSuite(action: VideoSuiteAction): Promise<VideoOutcome>
}

export function isVideoSuiteAction(value: unknown): value is VideoSuiteAction {
  return VIDEO_SUITE_ACTIONS.some((action) => action === value)
}
