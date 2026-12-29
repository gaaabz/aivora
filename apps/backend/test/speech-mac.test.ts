import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { BrandStore } from "../src/brand/brand-store.ts"
import { ClientsStore } from "../src/clients/clients-store.ts"
import { LibraryStore } from "../src/library/library-store.ts"
import { createMediaConverter, type MediaConverter } from "../src/library/media-converter.ts"
import { LotesStore } from "../src/lotes/lotes-store.ts"
import { createDictation, DICTATION_DIR } from "../src/videos/dictation.ts"
import { textOf } from "../src/videos/speech.ts"
import { createVideoStudio, type VideoStudio } from "../src/videos/video-studio.ts"
import { createVideoSuite, VIDEO_SUITE, type VideoSuite } from "../src/videos/video-suite.ts"

const REAL = process.platform === "darwin" && process.env.AIVORA_REAL_VIDEO === "1"
const INSTALL_MS = 6 * 60_000
const WORK_MS = 3 * 60_000
const EVIDENCE = resolve("evidence")
const SIGNAL = new AbortController().signal
const NAVY = 60
const WHITE = 200
const WORDS =
  "Hola. Hoy tenemos pan recién hecho en la panadería del barrio. Ven mañana y llévate dos barras por el precio de una."

describe.skipIf(!REAL)("the real speech engine on a Mac", { timeout: WORK_MS }, () => {
  let dir: string
  let client: string
  let spoken: string
  let suite: VideoSuite
  let converter: MediaConverter
  let library: LibraryStore
  let studio: VideoStudio

  const processes = () =>
    execFileSync("/bin/ps", ["-axo", "command="], { encoding: "utf8", maxBuffer: 2 ** 26 })
      .split("\n")
      .filter((line) => line.includes(dir))
  const allGone = () => vi.waitFor(() => expect(processes()).toEqual([]), { timeout: 10_000 })
  const ffmpeg = (...args: readonly string[]) =>
    execFileSync(
      suite.ffmpegTools()?.ffmpeg ?? "",
      ["-hide_banner", "-nostdin", "-v", "error", ...args],
      {
        maxBuffer: 2 ** 26,
      },
    )
  const brightest = (file: string, second: number) =>
    ffmpeg(
      ...["-ss", String(second), "-i", file, "-frames:v", "1"],
      ...["-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
    ).reduce((most, value) => Math.max(most, value), 0)
  const samples = () =>
    ffmpeg(...["-i", spoken, "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"])
  const dictation = () => createDictation({ dir, suite, converter })

  beforeAll(() => {
    const data = join(homedir(), "Library", "Application Support")
    mkdirSync(data, { recursive: true })
    mkdirSync(EVIDENCE, { recursive: true })
    dir = mkdtempSync(join(data, "Aivora de prueba "))
    const clients = new ClientsStore({ dir })
    const card = { name: "Sol", initials: "SO", color: "#22C55E", brandNotes: "" }
    client = clients.save(card).at(-1)?.id as string
    suite = createVideoSuite({ dir })
    converter = createMediaConverter({ tools: suite.ffmpegTools })
    library = new LibraryStore({
      dir,
      clients,
      lotes: new LotesStore({ dir, clients }),
      converter,
    })
    studio = createVideoStudio({
      dir,
      suite,
      images: { find: () => undefined },
      render: () => Promise.reject(new Error("not used here")),
      library,
      converter,
      brand: new BrandStore({ dir, clients }),
    })
    const voices = execFileSync("/usr/bin/say", ["-v", "?"], { encoding: "utf8" })
    const voice = /^(.+?)\s+es_ES\s/m.exec(voices)?.[1]
    if (voice === undefined) throw new Error("this Mac has no Spanish voice")
    spoken = join(dir, "spoken words.aiff")
    execFileSync("/usr/bin/say", ["-v", voice, "-o", spoken, WORDS])
  })

  afterAll(async () => {
    await studio?.close()
    await converter?.close()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it("installs the engine for its processor, free to open", { timeout: INSTALL_MS }, async () => {
    expect(suite.install("speech")).toBe(true)
    await vi.waitFor(() => expect(suite.status().speech.install.state).not.toBe("installing"), {
      timeout: INSTALL_MS,
    })
    expect(suite.status().speech.install).toEqual({ state: "installed" })
    const { cli } = suite.speechTools()
    expect(execFileSync("/usr/bin/xattr", [cli], { encoding: "utf8" })).not.toContain(
      "com.apple.quarantine",
    )
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", cli])
    expect(execFileSync(cli, ["--version"], { encoding: "utf8" })).toContain("1.9.2")
    const folder = dirname(cli)
    expect(readdirSync(folder)).toContain("LICENSE")
    const bytes = VIDEO_SUITE.speech.builds[`darwin-${process.arch}`]?.installedBytes ?? 0
    const kilobytes = execFileSync("/usr/bin/du", ["-skA", folder], { encoding: "utf8" })
    const real = Number.parseInt(kilobytes, 10) * 1024
    console.log(`${folder.replace(dir, "")}: ${real} bytes, ${bytes} declared`)
    expect(Math.abs(real - bytes)).toBeLessThan(200_000)
  })

  it("writes what a person dictates and keeps no audio", async () => {
    const started = Date.now()
    const text = await dictation().transcribe(samples(), SIGNAL)
    console.log(`dictation in ${Date.now() - started} ms: ${text}`)
    expect(text).toMatch(/pan recién hecho en la panadería/i)
    expect(text).toMatch(/mañana/i)
    expect(readdirSync(join(dir, DICTATION_DIR))).toEqual([])
    await allGone()
  })

  it("puts subtitles on a video", async () => {
    const mov = join(dir, "spoken video.mov")
    ffmpeg(
      ...["-f", "lavfi", "-i", "color=c=navy:s=720x1280:r=30", "-i", spoken, "-shortest"],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", mov],
    )
    const { file: video } = await library.made(client, "Spoken", undefined, (output) =>
      converter.video(mov, output, SIGNAL, () => undefined),
    )
    if (video.type !== "video") throw new Error("the video is not a video")
    const { language, lines } = await studio.listen({ clientId: client, video }, SIGNAL)
    expect(language).toBe("es")
    expect(lines.map(textOf).join(" ")).toMatch(/pan recién hecho/i)
    const end = Math.floor((video.durationMs ?? 0) / 1000)
    const { file, drawing } = await studio.edit(
      {
        clientId: client,
        name: "With subtitles",
        clips: [{ video, start: 0, end, focusX: 0.5, focusY: 0.5 }],
        fit: "crop",
        shape: "9:16",
        sound: "even",
        subtitles: { box: undefined, words: false },
      },
      SIGNAL,
    )
    expect(drawing?.letter).toBe("Montserrat")
    const stored = (id: string) => join(dir, "media", client, `${id}.mp4`)
    const word = lines.flat().find(({ text }) => /recién/i.test(text))
    expect(brightest(stored(video.id), word?.start ?? 0)).toBeLessThan(NAVY)
    expect(brightest(stored(file.id), word?.start ?? 0)).toBeGreaterThan(WHITE)
    copyFileSync(stored(file.id), join(EVIDENCE, `subtitles-${process.arch}.mp4`))
    expect(readdirSync(join(dir, "video-jobs"))).toEqual([])
    await allGone()
  })

  it("leaves no process and no audio after a cancelled dictation", async () => {
    const stop = new AbortController()
    const work = dictation().transcribe(
      Buffer.concat(Array.from({ length: 12 }, () => samples())),
      stop.signal,
    )
    work.catch(() => undefined)
    await vi.waitFor(
      () => expect(processes().some((line) => line.includes("whisper-cli"))).toBe(true),
      { timeout: 10_000, interval: 20 },
    )
    stop.abort()
    await expect(work).rejects.toMatchObject({ code: "cancelled" })
    await allGone()
    expect(readdirSync(join(dir, DICTATION_DIR))).toEqual([])
  })
})
