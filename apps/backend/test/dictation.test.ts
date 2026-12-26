import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import type { IncomingMessage } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { MAX_DICTATION_BYTES } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { MediaWork } from "../src/library/media-converter.ts"
import {
  answerDictation,
  createDictation,
  DICTATION_DIR,
  type Dictation,
  waveOf,
} from "../src/videos/dictation.ts"
import { HEARD_FILE, SPEECH_FILE } from "../src/videos/speech.ts"

const SOUND = Buffer.alloc(3200)
const REPORT = {
  result: { language: "es" },
  transcription: [
    { text: " Hola", offsets: { from: 0, to: 300 }, tokens: [] },
    { text: " equipo.", offsets: { from: 300, to: 700 }, tokens: [] },
  ],
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-dictation-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function dictation(listen: MediaWork["listen"], installed = true): Dictation {
  const media = { listen } as MediaWork
  return createDictation({
    dir,
    suite: {
      speechTools: () => {
        if (!installed) throw new Error("missing")
        return {
          cli: "whisper",
          model: join(dir, "model"),
          detector: join(dir, "vad"),
          font: "font",
        }
      },
    },
    converter: { work: (_signal, work) => work(media) },
  })
}

function leftovers(): readonly string[] {
  const root = join(dir, DICTATION_DIR)
  return existsSync(root) ? readdirSync(root) : []
}

function requestOf(sound: Buffer): IncomingMessage {
  return Readable.from([sound]) as unknown as IncomingMessage
}

const { signal } = new AbortController()

describe("dictation", () => {
  it("returns the text and deletes the audio", async () => {
    let heard = 0
    const text = await dictation(async (_cli, _args, folder) => {
      heard = readFileSync(join(folder, HEARD_FILE)).length
      writeFileSync(join(folder, SPEECH_FILE), JSON.stringify(REPORT))
    }).transcribe(SOUND, signal)
    expect(text).toBe("Hola equipo.")
    expect(heard).toBe(SOUND.length + 44)
    expect(leftovers()).toEqual([])
  })

  it("deletes the audio when the engine fails", async () => {
    const answer = await answerDictation(
      dictation(() => Promise.reject(new Error("boom"))),
      requestOf(SOUND),
      signal,
    )
    expect(answer.status).toBe(500)
    expect(answer.body).not.toContain("boom")
    expect(leftovers()).toEqual([])
  })

  it("says that the engine is not installed", async () => {
    const answer = await answerDictation(
      dictation(() => Promise.resolve(), false),
      requestOf(SOUND),
      signal,
    )
    expect(answer.status).toBe(409)
    expect(answer.body).toContain("falta instalar el motor de voz")
  })

  it("refuses audio over the limit and audio that is not 16 bit", async () => {
    const target = dictation(() => Promise.reject(new Error("not reached")))
    const long = await answerDictation(
      target,
      requestOf(Buffer.alloc(MAX_DICTATION_BYTES + 2)),
      signal,
    )
    expect(long.status).toBe(413)
    expect((await answerDictation(target, requestOf(Buffer.alloc(3)), signal)).status).toBe(400)
  })

  it("writes a mono 16 kHz header", () => {
    const wave = waveOf(SOUND)
    expect(wave.toString("ascii", 0, 4)).toBe("RIFF")
    expect(wave.readUInt32LE(24)).toBe(16_000)
    expect(wave.readUInt32LE(40)).toBe(SOUND.length)
  })
})
