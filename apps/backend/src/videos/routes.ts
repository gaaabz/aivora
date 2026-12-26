import { isVideoSuiteAction, suitePart } from "@aivora/contracts"
import type { AuditLog } from "../audit-log.ts"
import type { RouteAnswer } from "../harness-routes.ts"
import type { VideoStudio } from "./video-studio.ts"

export const VIDEO_PATH = "/video"
export const MAX_VIDEO_REQUEST_BYTES = 1024

const PART_OF = {
  install: "video",
  install_browser: "browser",
  install_ffmpeg: "ffmpeg",
  install_speech: "speech",
} as const

export interface VideoSurface {
  readonly studio: VideoStudio
  readonly audit: AuditLog
}

export function answerVideoStatus({ studio }: VideoSurface): RouteAnswer {
  return { status: 200, body: JSON.stringify(studio.status()) }
}

export async function answerVideoSuite(
  surface: VideoSurface,
  rawBody: string,
): Promise<RouteAnswer> {
  const { suite } = surface.studio
  let action: unknown
  try {
    action = (JSON.parse(rawBody) as { action?: unknown } | null)?.action
  } catch {}
  if (!isVideoSuiteAction(action)) {
    return {
      status: 400,
      body: JSON.stringify({
        error: "malformed_request",
        message: "Esta acción de vídeo no existe.",
      }),
    }
  }
  if (action === "cancel") {
    await suite.cancel()
  } else {
    const part = PART_OF[action]
    const { downloads } = suitePart(suite.status(), part)
    if (!suite.install(part)) return answerVideoStatus(surface)
    surface.audit.append({
      event: "capability.consent",
      id: part,
      version: suite.version,
      permissions: {
        "net.hosts": [...new Set(downloads.map(({ source }) => source))],
        "process.spawn": true,
      },
      actor: "user",
    })
  }
  return answerVideoStatus(surface)
}
