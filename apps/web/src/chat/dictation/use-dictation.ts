import { DICTATION_SECONDS, PART_SYSTEMS } from "@aivora/contracts"
import { useCallback, useEffect, useRef, useState } from "react"

import { askVideo, readVideoBridge } from "@/media/video-status"

import { microphoneError, SYSTEM_MICROPHONE, savedMicrophone } from "./microphone"
import { transcribe } from "./transcribe"

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing"

export interface DictationControls {
  readonly phase: DictationPhase
  readonly seconds: number
  readonly error: string | undefined
  readonly missing: boolean
  readonly dismiss: () => void
  readonly start: () => void
  readonly finish: () => void
  readonly discard: () => void
}

interface Take {
  readonly over: AbortController
  recorder?: MediaRecorder
}

async function engineInstalled(): Promise<boolean> {
  const outcome = await askVideo(
    readVideoBridge((globalThis as { aivora?: unknown }).aivora),
    undefined,
  )
  if (!outcome.ok) throw new Error(outcome.message)
  const { speech } = outcome.status
  if (!speech.supported) throw new Error(`El dictado solo funciona en ${PART_SYSTEMS.speech}.`)
  return speech.install.state === "installed"
}

function openMicrophone(): Promise<MediaStream> {
  const id = savedMicrophone()
  return navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, ...(id === SYSTEM_MICROPHONE ? {} : { deviceId: { ideal: id } }) },
  })
}

function record(stream: MediaStream, take: Take): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const recorder = new MediaRecorder(stream)
    const parts: Blob[] = []
    recorder.ondataavailable = ({ data }) => parts.push(data)
    recorder.onstop = () => resolve(new Blob(parts, { type: recorder.mimeType }))
    recorder.onerror = () => reject(new Error("No se pudo grabar el audio."))
    take.recorder = recorder
    recorder.start()
  })
}

function stop({ recorder }: Take): void {
  if (recorder !== undefined && recorder.state !== "inactive") recorder.stop()
}

export function useDictation(active: boolean, onText: (text: string) => void): DictationControls {
  const [phase, setPhase] = useState<DictationPhase>("idle")
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string>()
  const [missing, setMissing] = useState(false)
  const current = useRef<Take | null>(null)
  const write = useRef(onText)
  write.current = onText

  const discard = useCallback(() => {
    const take = current.current
    current.current = null
    if (take === null) return
    take.over.abort()
    stop(take)
    setPhase("idle")
  }, [])

  const finish = useCallback(() => {
    if (current.current !== null) stop(current.current)
  }, [])

  const run = useCallback(async (take: Take): Promise<void> => {
    const { signal } = take.over
    let stream: MediaStream | undefined
    try {
      const installed = await engineInstalled()
      if (signal.aborted) return
      setMissing(!installed)
      if (!installed) return
      stream = await openMicrophone().catch((reason: unknown) => {
        throw new Error(microphoneError(reason))
      })
      if (signal.aborted) return
      const recorded = record(stream, take)
      setSeconds(0)
      setPhase("recording")
      const recording = await recorded
      for (const track of stream.getTracks()) track.stop()
      if (signal.aborted) return
      setPhase("transcribing")
      const text = await transcribe(recording, signal)
      if (signal.aborted) return
      if (text === "") setError("No se oyó ninguna palabra. Prueba más cerca del micrófono.")
      else write.current(text)
    } catch (reason) {
      if (!signal.aborted) {
        setError(reason instanceof Error ? reason.message : "No se pudo dictar.")
      }
    } finally {
      for (const track of stream?.getTracks() ?? []) track.stop()
      if (current.current === take) {
        current.current = null
        setPhase("idle")
      }
    }
  }, [])

  const start = useCallback(() => {
    if (current.current !== null) return
    const take: Take = { over: new AbortController() }
    current.current = take
    setError(undefined)
    setPhase("starting")
    void run(take)
  }, [run])

  useEffect(() => {
    if (phase !== "recording") return
    const from = Date.now()
    const timer = setInterval(() => {
      const passed = Math.floor((Date.now() - from) / 1000)
      setSeconds(passed)
      if (passed >= DICTATION_SECONDS) finish()
    }, 250)
    return () => clearInterval(timer)
  }, [phase, finish])

  useEffect(() => {
    if (!active) {
      discard()
      setError(undefined)
    }
  }, [active, discard])

  useEffect(() => discard, [discard])

  const dismiss = useCallback(() => setMissing(false), [])

  return { phase, seconds, error, missing, dismiss, start, finish, discard }
}
