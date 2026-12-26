import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { readFile, rm } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import { join } from "node:path"
import { DICTATION_RATE, MAX_DICTATION_BYTES } from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import type { MediaConverter } from "../library/media-converter.ts"
import { ARGS_FILE, HEARD_FILE, listenArgs, SPEECH_FILE, textOf, transcriptOf } from "./speech.ts"
import type { SpeechTools, VideoSuite } from "./video-suite.ts"

export const DICTATION_DIR = "dictation"
const TIMEOUT_MS = 5 * 60_000
const HEADER_BYTES = 44
const REMOVE = { recursive: true, force: true, maxRetries: 4, retryDelay: 50 } as const

export interface DictationOptions {
  readonly dir?: string
  readonly suite: Pick<VideoSuite, "speechTools">
  readonly converter: Pick<MediaConverter, "work">
}

export interface Dictation {
  transcribe(sound: Buffer, signal: AbortSignal): Promise<string>
}

export class DictationError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function waveOf(sound: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  header.write("RIFF", 0, "ascii")
  header.writeUInt32LE(HEADER_BYTES - 8 + sound.length, 4)
  header.write("WAVEfmt ", 8, "ascii")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(DICTATION_RATE, 24)
  header.writeUInt32LE(DICTATION_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "ascii")
  header.writeUInt32LE(sound.length, 40)
  return Buffer.concat([header, sound])
}

export function createDictation({ dir, suite, converter }: DictationOptions): Dictation {
  const root = dir === undefined ? undefined : join(dir, DICTATION_DIR)
  const ready = root === undefined ? Promise.resolve() : rm(root, REMOVE).catch(() => undefined)

  function engine(): SpeechTools {
    try {
      return suite.speechTools()
    } catch {
      throw new DictationError(409, "Para dictar falta instalar el motor de voz.")
    }
  }

  return {
    async transcribe(sound, requested) {
      if (sound.length === 0 || sound.length % 2 !== 0) {
        throw new DictationError(400, "El audio no es válido.")
      }
      const tools = engine()
      if (root === undefined) throw new DictationError(500, "No hay carpeta de datos.")
      const signal = AbortSignal.any([requested, AbortSignal.timeout(TIMEOUT_MS)])
      await ready
      return converter.work(signal, async (media) => {
        const job = join(root, randomUUID())
        try {
          mkdirSync(job, { recursive: true })
          writeFileSync(join(job, HEARD_FILE), waveOf(sound))
          writeFileSync(join(job, ARGS_FILE), listenArgs(tools, job, "auto").join("\n"))
          await media.listen(tools.cli, [`@${ARGS_FILE}`], job, () => undefined)
          const report: unknown = JSON.parse(await readFile(join(job, SPEECH_FILE), "utf8"))
          return transcriptOf(report).lines.map(textOf).join(" ")
        } finally {
          await rm(job, REMOVE).catch(() => {
            process.stderr.write(`aivora-backend: ${job} could not be removed\n`)
          })
        }
      })
    },
  }
}

export async function answerDictation(
  dictation: Dictation,
  request: IncomingMessage,
  signal: AbortSignal,
): Promise<RouteAnswer> {
  const refuse = (status: number, message: string): RouteAnswer => ({
    status,
    body: JSON.stringify({ message }),
  })
  try {
    const parts: Buffer[] = []
    let size = 0
    for await (const part of request as AsyncIterable<Buffer>) {
      size += part.length
      if (size <= MAX_DICTATION_BYTES) parts.push(part)
      else parts.length = 0
    }
    if (size > MAX_DICTATION_BYTES) return refuse(413, "El dictado es demasiado largo.")
    const text = await dictation.transcribe(Buffer.concat(parts), signal)
    return { status: 200, body: JSON.stringify({ text }) }
  } catch (error) {
    return error instanceof DictationError
      ? refuse(error.status, error.message)
      : refuse(500, "El motor de voz no pudo transcribir el dictado. Puedes intentarlo otra vez.")
  }
}
