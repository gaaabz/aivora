import type { VideoBridge, VideoOutcome, VideoStatus, VideoSuiteAction } from "@aivora/contracts"
import { useCallback, useEffect, useState } from "react"

const POLL_MS = 1000

export const NO_VIDEO_BRIDGE_MESSAGE = "Esta ventana no puede consultar los vídeos."

export function readVideoBridge(candidate: unknown): VideoBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<VideoBridge>).videoStatus === "function"
    ? (candidate as VideoBridge)
    : undefined
}

export async function askVideo(
  bridge: VideoBridge | undefined,
  action?: VideoSuiteAction,
): Promise<VideoOutcome> {
  if (bridge === undefined) return { ok: false, message: NO_VIDEO_BRIDGE_MESSAGE }
  try {
    return await (action === undefined ? bridge.videoStatus() : bridge.changeVideoSuite(action))
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export interface VideoStatusState {
  readonly status: VideoStatus | undefined
  readonly error: string | undefined
  readonly change: (action?: VideoSuiteAction) => Promise<void>
}

export function useVideoStatus(): VideoStatusState {
  const [status, setStatus] = useState<VideoStatus>()
  const [error, setError] = useState<string>()

  const ask = useCallback(async (action?: VideoSuiteAction): Promise<void> => {
    const outcome = await askVideo(
      readVideoBridge((globalThis as { aivora?: unknown }).aivora),
      action,
    )
    setError(outcome.ok ? undefined : outcome.message)
    if (outcome.ok) setStatus(outcome.status)
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let current = true
    const poll = async (): Promise<void> => {
      await ask()
      if (current) timer = setTimeout(() => void poll(), POLL_MS)
    }
    void poll()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [ask])

  return { status, error, change: ask }
}
