import { DICTATION_PATH, DICTATION_RATE, MAX_DICTATION_BYTES } from "@aivora/contracts"

import { askBackend } from "@/media/library-api"

export function samplesOf(channels: readonly Float32Array[]): Int16Array<ArrayBuffer> {
  const length = Math.min(channels[0]?.length ?? 0, MAX_DICTATION_BYTES / 2)
  const samples = new Int16Array(length)
  for (let index = 0; index < length; index += 1) {
    const sum = channels.reduce((total, channel) => total + (channel[index] ?? 0), 0)
    samples[index] = Math.round(Math.max(-1, Math.min(1, sum / channels.length)) * 32_767)
  }
  return samples
}

export function appended(draft: string, text: string): string {
  return draft === "" || /\s$/.test(draft) ? draft + text : `${draft} ${text}`
}

async function samplesIn(recording: Blob): Promise<Int16Array<ArrayBuffer>> {
  const context = new OfflineAudioContext(1, 1, DICTATION_RATE)
  const sound = await context.decodeAudioData(await recording.arrayBuffer())
  return samplesOf(
    Array.from({ length: sound.numberOfChannels }, (_, index) => sound.getChannelData(index)),
  )
}

export async function transcribe(recording: Blob, signal: AbortSignal): Promise<string> {
  const samples = await samplesIn(recording)
  let response: Response
  try {
    response = await askBackend(DICTATION_PATH, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: samples,
      signal,
    })
  } catch {
    throw new Error("No se pudo contactar con el motor de voz.")
  }
  const { text, message } = (await response.json()) as { text?: unknown; message?: unknown }
  if (response.ok && typeof text === "string") return text
  throw new Error(typeof message === "string" ? message : "No se pudo transcribir el dictado.")
}
