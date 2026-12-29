import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import type { VideoStatus } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createAuditLog } from "../src/audit-log.ts"
import type { ClientFont } from "../src/designs/design-renderer.ts"
import { readDesignSource } from "../src/designs/design-source.ts"
import type { LibraryStore } from "../src/library/library-store.ts"
import {
  createMediaConverter,
  type MediaConverter,
  type MediaWork,
} from "../src/library/media-converter.ts"
import { startServer } from "../src/server.ts"
import {
  checkFindings,
  progressOf,
  type RenderVideo,
  renderEnvironment,
} from "../src/videos/hyperframes.ts"
import { writeTranscript } from "../src/videos/speech.ts"
import { createVideoStudio } from "../src/videos/video-studio.ts"
import { removeData } from "./lib/database.ts"
import { ttfOf } from "./lib/font.ts"
import { levelsReport } from "./lib/levels.ts"
import { mp4Of } from "./lib/mp4.ts"
import { fakeSuite } from "./lib/video-suite.ts"

const SIGNAL = new AbortController().signal

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-video-studio-"))
})

afterEach(() => {
  removeData(dir)
})

const good: RenderVideo = async ({ job }) => {
  const output = join(job, "video.mp4")
  writeFileSync(output, mp4Of(1080, 1920, 6000))
  return output
}

const NO_LIBRARY: Pick<LibraryStore, "list" | "made"> = {
  list: () => [],
  made: () => Promise.reject(new Error("unused")),
}

function studio(
  render: RenderVideo,
  suite = fakeSuite(),
  library = NO_LIBRARY,
  converter: Pick<MediaConverter, "work"> = createMediaConverter({ tools: () => undefined }),
  own: readonly ClientFont[] = [],
) {
  return createVideoStudio({
    dir,
    suite,
    render,
    library,
    converter,
    brand: {
      sheet: () => ({
        clientId: "sol",
        revision: 0,
        items: [],
        proposals: [],
        doubts: [],
        fonts: [],
        versions: [],
      }),
      ownFonts: () => own,
    },
    images: {
      find: (clientId, id) =>
        clientId === "sol" && id === "one"
          ? { id: "one", type: "image", mime: "image/png", width: 1, height: 1 }
          : undefined,
    },
  })
}

function request(pieceId = "p1", html = "<p>Hola</p>") {
  return { clientId: "sol", pieceId, seconds: 6, html, css: "p{color:#fff}" }
}

const jobsLeft = () =>
  existsSync(join(dir, "video-jobs")) ? readdirSync(join(dir, "video-jobs")) : []

const untilAborted: RenderVideo = (_request, signal, onProgress) => {
  onProgress("rendering", 40)
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason))
  })
}

describe("the video studio", () => {
  it("gives the job only the images it names and stores the result with the client", async () => {
    mkdirSync(join(dir, "media", "sol"), { recursive: true })
    writeFileSync(join(dir, "media", "sol", "one.png"), "one")
    writeFileSync(join(dir, "media", "sol", "two.png"), "two")
    let assets: readonly string[] = []
    const target = studio((input, signal, onProgress) => {
      assets = readdirSync(join(input.project, "assets"))
      return good(input, signal, onProgress)
    })
    const video = await target.create(request("p1", '<img src="one">'), SIGNAL)
    expect(assets).toEqual(["one.png"])
    expect(video).toMatchObject({ type: "video", width: 1080, height: 1920, durationMs: 6000 })
    expect(target.find("sol", video.id)).toEqual(video)
    expect(readDesignSource(dir, "sol", video.id)).toEqual({
      html: '<img src="one">',
      css: "p{color:#fff}",
      width: 1080,
      height: 1920,
      seconds: 6,
    })
    expect(target.find("luna", video.id)).toBeUndefined()
    expect(target.find("sol", "../x")).toBeUndefined()
    expect(jobsLeft()).toEqual([])
    await expect(target.create(request("p1", '<img src="gone">'), SIGNAL)).rejects.toMatchObject({
      code: "unknown_media",
    })
  })

  it("copies GSAP only for a video with JavaScript and stores its code", async () => {
    const seen: unknown[] = []
    const target = studio((input, signal, onProgress) => {
      seen.push([input.scripted, readdirSync(input.project).sort()])
      return good(input, signal, onProgress)
    })
    await target.create(request(), SIGNAL)
    const { id } = await target.create({ ...request(), javascript: "const tl = 1" }, SIGNAL)
    expect(seen).toEqual([
      [false, ["index.html"]],
      [true, ["gsap.min.js", "index.html"]],
    ])
    expect(readDesignSource(dir, "sol", id)).toMatchObject({ javascript: "const tl = 1" })
  })

  it("copies the named fonts of the client into the job and removes them with it", async () => {
    const file = join(dir, "miga.otf")
    writeFileSync(file, "miga")
    const own = { id: "f1", family: "Miga", weight: "400", style: "normal", format: "otf" } as const
    const css = "p{font-family:Miga}"
    let copied = ""
    const render: RenderVideo = async (input, signal, onProgress) => {
      copied = readFileSync(join(input.project, "brand", "f1.otf"), "utf8")
      expect(readdirSync(input.project).sort()).toEqual(["brand", "index.html"])
      expect(readFileSync(join(input.project, "index.html"), "utf8")).toContain("brand/f1.otf")
      return good(input, signal, onProgress)
    }
    const target = studio(render, fakeSuite(), NO_LIBRARY, undefined, [{ ...own, file }])
    await target.create({ ...request(), css }, SIGNAL)
    expect(copied).toBe("miga")
    expect(jobsLeft()).toEqual([])
    const missing = fakeSuite({
      designTools: () => {
        throw new Error("missing")
      },
    })
    const without = studio(good, missing)
    await without.create({ ...request(), css: "p{font-family:Poppins}" }, SIGNAL)
    await expect(
      without.create({ ...request(), css: "p{font-family:Anton}" }, SIGNAL),
    ).rejects.toMatchObject({ code: "malformed_request", field: "css" })
  })

  it("stores nothing when the render fails or gives another video", async () => {
    const wrong: RenderVideo = async ({ job }) => {
      const output = join(job, "video.mp4")
      writeFileSync(output, mp4Of(1080, 1920, 2000))
      return output
    }
    await expect(studio(wrong).create(request(), SIGNAL)).rejects.toMatchObject({
      code: "invalid_video",
    })
    const broken = studio(async () => {
      throw new Error("roto")
    })
    await expect(broken.create(request(), SIGNAL)).rejects.toThrow("roto")
    expect(jobsLeft()).toEqual([])
    expect(existsSync(join(dir, "media"))).toBe(false)
  })

  it("leaves the video alone when its still parts cannot be measured or it is stopped", async () => {
    const target = studio(good)
    const video = await target.create(request(), SIGNAL)
    expect(await target.still("sol", video, SIGNAL)).toBeUndefined()
    const stop = new AbortController()
    const stuck = studio(good, fakeSuite(), NO_LIBRARY, { work: () => new Promise(() => {}) })
    const measured = stuck.still("sol", video, stop.signal)
    stop.abort(new Error("stop"))
    expect(await measured).toBeUndefined()
    expect(target.find("sol", video.id)).toEqual(video)
  })

  it("makes one at a time, shows the progress and lets a waiting one leave", async () => {
    const target = studio(untilAborted)
    const [first, second] = [new AbortController(), new AbortController()]
    const running = target.create(request("p1"), first.signal)
    const waiting = target.create(request("p2"), second.signal)
    const ended = Promise.allSettled([running, waiting])
    await vi.waitFor(() =>
      expect(target.status().jobs).toEqual([
        { pieceId: "p1", stage: "rendering", percent: 40 },
        { pieceId: "p2", stage: "waiting", percent: 0 },
      ]),
    )
    await expect(target.create(request("p1"), SIGNAL)).rejects.toMatchObject({
      code: "video_running",
    })
    second.abort(new Error("stop"))
    expect(target.status().jobs.map(({ pieceId }) => pieceId)).toEqual(["p1"])
    first.abort(new Error("stop"))
    expect((await ended).map(({ status }) => status)).toEqual(["rejected", "rejected"])
    await vi.waitFor(() => expect(target.status().jobs).toEqual([]))
    expect(jobsLeft()).toEqual([])
  })

  it("removes what an earlier run left and stops the work when it closes", async () => {
    mkdirSync(join(dir, "video-jobs", "old"), { recursive: true })
    const target = studio(untilAborted)
    const ended = expect(target.create(request(), SIGNAL)).rejects.toMatchObject({
      code: "cancelled",
    })
    await vi.waitFor(() => expect(target.status().jobs[0]?.stage).toBe("rendering"))
    expect(jobsLeft()).not.toContain("old")
    await target.close()
    await ended
    expect(jobsLeft()).toEqual([])
  })
})

describe("an edit", () => {
  const video = { id: "v1", type: "video", mime: "video/mp4", width: 1280, height: 720 } as const
  const clips = [{ video, focusX: 0.5, focusY: 0.5 }]
  const edit = { clientId: "sol", name: "Corto", clips, fit: "crop" }

  it("shows its progress and leaves no job when it is stopped or Aivora closes", async () => {
    const converter: Pick<MediaConverter, "work"> = {
      work: (signal, work) =>
        work({
          probe: async () => ({ index: 0, seconds: 4, color: "", rate: "30/1", sound: false }),
          run: (_args, onSeconds) => {
            onSeconds?.(1)
            return new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason))
            })
          },
          listen: () => Promise.reject(new Error("unused")),
        }),
    }
    const library: Pick<LibraryStore, "list" | "made"> = {
      list: () => [],
      made: async (_clientId, _name, _from, write) => {
        await write(join(dir, "out"))
        throw new Error("unreachable")
      },
    }
    const target = studio(good, fakeSuite(), library, converter)
    const running = () =>
      vi.waitFor(() =>
        expect(target.status().jobs).toEqual([{ videoId: "v1", stage: "editing", percent: 25 }]),
      )
    const stop = new AbortController()
    const stopped = expect(target.edit(edit, stop.signal)).rejects.toThrow("stop")
    await running()
    stop.abort(new Error("stop"))
    await stopped
    expect(target.status().jobs).toEqual([])
    const closed = expect(target.edit(edit, SIGNAL)).rejects.toMatchObject({ code: "cancelled" })
    await running()
    await target.close()
    await closed
    expect(target.status().jobs).toEqual([])
  })

  it("measures the silences of each clip with sound and leaves the others whole", async () => {
    const ran: string[] = []
    const converter: Pick<MediaConverter, "work"> = {
      work: (_signal, work) =>
        work({
          probe: async (path) => ({
            index: 0,
            seconds: 8,
            color: "",
            rate: "30/1",
            sound: basename(path) === "v1.mp4",
          }),
          run: async (args, _onSeconds, folder) => {
            ran.push(args.join(" "))
            const report = levelsReport(8, [
              [0, 1.5],
              [5.96, 8],
            ])
            if (args.at(-1) === "-") writeFileSync(join(folder as string, "levels.txt"), report)
            else writeFileSync(join(dir, "out"), mp4Of(1280, 720, 12_033))
          },
          listen: () => Promise.reject(new Error("unused")),
        }),
    }
    const library: Pick<LibraryStore, "list" | "made"> = {
      list: () => [],
      made: async (clientId, name, _from, write) => {
        await write(join(dir, "out"))
        return { clientId, name, file: { ...video, id: "new" } }
      },
    }
    const target = studio(good, fakeSuite(), library, converter)
    const both = [...clips, { ...clips[0], video: { ...video, id: "v2" } }] as typeof clips
    const { silences } = await target.edit({ ...edit, clips: both, silences: "natural" }, SIGNAL)
    expect(silences).toMatchObject({ removed: 1, whole: [{ clip: 1, sound: false }] })
    expect(silences?.seconds).toBeCloseTo(119 / 30)
    expect(ran).toHaveLength(2)
    expect(ran[1]).toContain("select=")
    expect(jobsLeft()).toEqual([])
  })
})

describe("the words removed in an edit", () => {
  const video = { id: "v1", type: "video", mime: "video/mp4", width: 1080, height: 1920 } as const
  const REPORT = levelsReport(8, [
    [0, 2],
    [2.3, 2.6],
    [3, 8],
  ])
  const line = [
    { text: "Hola,", start: 1, end: 2 },
    { text: "eh,", start: 2.3, end: 2.9 },
    { text: "vamos.", start: 3, end: 4 },
  ]

  function editor(made: number) {
    const seen = { drawn: "", command: "" }
    const file = join(dir, "marca.ttf")
    writeFileSync(file, ttfOf("Marca", 700, { a: 500 }))
    mkdirSync(join(dir, "media", "sol"), { recursive: true })
    const converter: Pick<MediaConverter, "work"> = {
      work: (_signal, work) =>
        work({
          probe: async () => ({ index: 0, seconds: 8, color: "", rate: "30/1", sound: true }),
          run: async (args, _onSeconds, folder) => {
            if (args.at(-1) === "-") {
              writeFileSync(join(folder as string, "levels.txt"), REPORT)
              return
            }
            seen.command = args.join(" ")
            seen.drawn = readFileSync(join(folder as string, "subtitles.ass"), "utf8")
            writeFileSync(join(dir, "out"), mp4Of(1080, 1920, made))
          },
          listen: () => Promise.reject(new Error("unused")),
        }),
    }
    const library: Pick<LibraryStore, "list" | "made"> = {
      list: () => [],
      made: async (clientId, name, _from, write) => {
        await write(join(dir, "out"))
        return { clientId, name, file: { ...video, id: "new" } }
      },
    }
    const own = [
      { id: "f", family: "Marca", weight: "700", style: "normal", file, format: "ttf" },
    ] as const
    return { target: studio(good, fakeSuite(), library, converter, own), seen }
  }

  const request = {
    ...{ clientId: "sol", name: "Limpio", fit: "crop" },
    clips: [
      { video, focusX: 0.5, focusY: 0.5 },
      { video, end: 2, focusX: 0.5, focusY: 0.5 },
    ],
    subtitles: { box: undefined, words: false },
    removeWords: [{ line: 1, text: "eh" }],
  }

  it("leave the subtitles too, and a clip without them stays whole", async () => {
    const { target, seen } = editor(9467)
    writeTranscript(dir, "sol", "v1", { language: "es", lines: [line] })
    const { words, silences } = await target.edit(request, SIGNAL)
    expect(words).toMatchObject({
      removed: [{ clip: 0, second: 2.3, text: "eh,", clear: true }],
      left: [],
    })
    expect(words?.seconds).toBeCloseTo(16 / 30)
    expect(silences).toBeUndefined()
    expect(seen.command.match(/select=/g)).toHaveLength(1)
    expect(seen.drawn).toContain("Hola, vamos.")
    expect(seen.drawn).not.toContain("eh")
    expect(jobsLeft()).toEqual([])
  })

  it("stay, with the reason, when their second is a guess or is not in the clips", async () => {
    const { target, seen } = editor(5000)
    const guessed = line.map((word) => ({ ...word, guessed: true }))
    const later = [{ text: "Adiós.", start: 7, end: 7.5 }]
    writeTranscript(dir, "sol", "v1", { language: "es", lines: [guessed, later] })
    const { words } = await target.edit(
      {
        ...request,
        clips: [{ video, end: 5, focusX: 0.5, focusY: 0.5 }],
        removeWords: [...request.removeWords, { line: 2, text: "adiós" }],
      },
      SIGNAL,
    )
    expect(words).toMatchObject({
      removed: [],
      left: [
        { second: 2.3, why: "guessed" },
        { second: 7, why: "outside" },
      ],
      seconds: 0,
    })
    expect(seen.command).not.toContain("select=")
    expect(seen.drawn).toContain("Hola, eh, vamos.")
  })

  it("need a transcript before anything starts", () => {
    const { target } = editor(5000)
    expect(() => target.edit({ ...request, subtitles: undefined }, SIGNAL)).toThrow(
      "transcribe_video",
    )
    expect(jobsLeft()).toEqual([])
  })
})

describe("the texts of an edit", () => {
  const video = { id: "v1", type: "video", mime: "video/mp4", width: 1080, height: 1920 } as const
  const words = { a: 500, " ": 250 }
  const text = { start: 0, end: 9, place: "bottom", size: "medium", animation: "fade" } as const

  it("need no voice part or transcript, on a video without sound", async () => {
    const file = join(dir, "marca.ttf")
    writeFileSync(file, ttfOf("Marca", 700, words))
    let drawn = ""
    let command = ""
    const converter: Pick<MediaConverter, "work"> = {
      work: (_signal, work) =>
        work({
          probe: async () => ({ index: 0, seconds: 4, color: "", rate: "30/1", sound: false }),
          run: async (args, _onSeconds, folder) => {
            command = args.join(" ")
            drawn = readFileSync(join(folder as string, "subtitles.ass"), "utf8")
            expect(existsSync(join(folder as string, "fonts", "marca.ttf"))).toBe(true)
            writeFileSync(join(dir, "out"), mp4Of(1080, 1920, 4000))
          },
          listen: () => Promise.reject(new Error("unused")),
        }),
    }
    const library: Pick<LibraryStore, "list" | "made"> = {
      list: () => [],
      made: async (clientId, name, _from, write) => {
        await write(join(dir, "out"))
        return { clientId, name, file: { ...video, id: "new" } }
      },
    }
    const suite = fakeSuite({
      speechTools: () => {
        throw new Error("speech_missing")
      },
    })
    const own = [
      { id: "f", family: "Marca", weight: "700", style: "normal", file, format: "ttf" },
    ] as const
    const target = studio(good, suite, library, converter, own)
    const request = {
      ...{ clientId: "sol", name: "Título", fit: "crop" },
      clips: [{ video, focusX: 0.5, focusY: 0.5 }],
    }
    const items = [
      { ...text, text: "aa aaa" },
      { ...text, text: "tarde", start: 6 },
    ]
    const { drawing } = await target.edit({ ...request, texts: { box: undefined, items } }, SIGNAL)
    expect(drawing).toMatchObject({ letter: "Marca", texts: { late: ["tarde"] } })
    expect(command.match(/ass=filename=subtitles\.ass/g)).toHaveLength(1)
    expect(drawn.match(/^Dialogue/gm)).toHaveLength(1)
    expect(drawn).toContain("0:00:00.00,0:00:04.00,Text")
    const subtitled = { ...request, subtitles: { box: undefined, words: true } }
    expect(() => target.edit(subtitled, SIGNAL)).toThrow("speech_missing")
    expect(jobsLeft()).toEqual([])
  })
})

describe("listening to a video", () => {
  const video = { id: "v1", type: "video", mime: "video/mp4", width: 720, height: 1280 } as const
  const word = (text: string, from: number, to: number, p = 0.9) => ({
    text: ` ${text}`,
    offsets: { from, to },
    tokens: [{ text: ` ${text}`, p }],
  })

  function listener(sound: boolean, listen: MediaWork["listen"]) {
    mkdirSync(join(dir, "media", "sol"), { recursive: true })
    writeFileSync(join(dir, "media", "sol", "v1.mp4"), mp4Of(720, 1280, 4000))
    return studio(good, fakeSuite(), NO_LIBRARY, {
      work: (_signal, work) =>
        work({
          probe: async () => ({ index: 0, seconds: 4, color: "", rate: "30/1", sound }),
          run: async () => undefined,
          listen,
        }),
    })
  }

  it("saves the text, listens once and corrects it without listening again", async () => {
    let times = 0
    const name = "Cafetería Ñandú\n--translate"
    const client = { id: "sol", name, initials: "CÑ", color: "#22C55E", brandNotes: "" }
    writeFileSync(join(dir, "clients.json"), JSON.stringify({ version: 1, clients: [client] }))
    let given: readonly string[] = []
    const target = listener(true, async (_cli, args, folder) => {
      times += 1
      expect(args).toEqual(["@listen.txt"])
      given = readFileSync(join(folder, "listen.txt"), "utf8").split("\n")
      const transcription = [word("Hola", 0, 400), word("Nyandu.", 400, 900, 0.3)]
      writeFileSync(
        join(folder, "speech.json"),
        JSON.stringify({ result: { language: "es" }, transcription }),
      )
    })
    const request = { clientId: "sol", video }
    const heard = await target.listen(request, SIGNAL)
    expect(heard.lines[0]?.map(({ text, unsure }) => [text, unsure])).toEqual([
      ["Hola", undefined],
      ["Nyandu.", true],
    ])
    expect(given.slice(-2)).toEqual(["--prompt", "Cafetería Ñandú --translate"])
    expect(await target.listen(request, SIGNAL)).toEqual(heard)
    expect(target.correct("sol", video, [{ line: 1, text: "Hola, Ñandú." }]).lines[0]).toEqual([
      { text: "Hola,", start: 0, end: 0.4 },
      { text: "Ñandú.", start: 0.4, end: 0.9 },
    ])
    expect((await target.listen(request, SIGNAL)).lines[0]?.[1]?.text).toBe("Ñandú.")
    expect(times).toBe(1)
    expect(() => target.correct("sol", video, [{ line: 2, text: "x" }])).toThrow("tiene 1")
    expect(jobsLeft()).toEqual([])
  })

  it("saves nothing without sound or when it is stopped", async () => {
    const silent = listener(false, async () => undefined)
    await expect(silent.listen({ clientId: "sol", video }, SIGNAL)).rejects.toMatchObject({
      code: "no_sound",
    })
    const stop = new AbortController()
    const stopped = listener(true, async () => {
      stop.abort(new Error("stop"))
      throw new Error("stop")
    })
    await expect(stopped.listen({ clientId: "sol", video }, stop.signal)).rejects.toThrow("stop")
    await stopped.close()
    expect(stopped.status().jobs).toEqual([])
    expect(jobsLeft()).toEqual([])
    expect(readdirSync(join(dir, "media", "sol"))).toEqual(["v1.mp4"])
  })
})

describe("the HyperFrames process", () => {
  it("gets its own folders, no telemetry and none of the user's variables", () => {
    const environment = (grouped: boolean) =>
      renderEnvironment(
        {
          job: dir,
          project: join(dir, "project"),
          tools: {
            cli: "cli",
            gsap: "gsap",
            browser: "browser",
            ffmpeg: "ffmpeg",
            ffprobe: "ffprobe",
          },
          scripted: true,
        },
        join(dir, "offline.cjs"),
        {
          Path: "bin",
          USERPROFILE: "C:/Users/me",
          ANTHROPIC_API_KEY: "secret",
          NODE_OPTIONS: "-x",
        },
        grouped,
      )
    const env = environment(false)
    expect(env).not.toHaveProperty("AIVORA_GROUP_LEADER")
    expect(environment(true)).toMatchObject({ AIVORA_GROUP_LEADER: "1" })
    expect(environment(true)).not.toHaveProperty("AIVORA_MEMORY_LIMIT_MB")
    expect(env).toMatchObject({
      Path: "bin",
      HYPERFRAMES_NO_TELEMETRY: "1",
      HYPERFRAMES_CHROME_SANDBOX: "1",
      PRODUCER_RESTRICT_PAGE_NETWORK: "true",
      AIVORA_MEMORY_LIMIT_MB: "4096",
      HYPERFRAMES_NO_UPDATE_CHECK: "1",
      HYPERFRAMES_NO_AUTO_INSTALL: "1",
    })
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY")
    for (const name of ["USERPROFILE", "HOME", "TEMP", "APPDATA", "HYPERFRAMES_CONFIG_DIR"]) {
      expect(env[name]?.startsWith(dir), name).toBe(true)
    }
    expect(env.NODE_OPTIONS).toContain("offline.cjs")
  })

  it("reads the errors of a check and never takes an unreadable one as good", () => {
    expect(checkFindings('{"ok":true}')).toEqual([])
    const lint = {
      findings: [
        { severity: "error", code: "missing_asset", message: "Falta assets/a.png" },
        { severity: "warning", code: "other", message: "Nada" },
      ],
    }
    expect(checkFindings(JSON.stringify({ ok: false, lint }))).toEqual([
      "missing_asset · Falta assets/a.png",
    ])
    expect(checkFindings('{"ok":false,"error":{"code":"x","message":"Sin navegador"}}')).toEqual([
      "Sin navegador",
    ])
    expect(checkFindings('{"ok":false}')).toBeUndefined()
    expect(checkFindings("nada")).toBeUndefined()
  })

  it("reads the progress lines", () => {
    expect(progressOf('@hf-progress {"pct":41.6}')).toBe(42)
    expect(progressOf('@hf-progress {"pct":400}')).toBeUndefined()
    expect(progressOf("@hf-progress nope")).toBeUndefined()
    expect(progressOf("41 %")).toBeUndefined()
  })
})

describe("the video route", () => {
  it("answers the status and records the person's consent to install", async () => {
    const install = vi.fn((_part: string) => true)
    const cancel = vi.fn(async () => undefined)
    const audit = createAuditLog()
    const server = await startServer({
      token: "launch",
      allowedOrigins: ["http://localhost:5173"],
      videos: { studio: studio(good, fakeSuite({ install, cancel })), audit },
    })
    const url = `http://127.0.0.1:${server.port}/video`
    const origin = { origin: "http://localhost:5173" }
    const headers = {
      ...origin,
      authorization: "Bearer launch",
      "content-type": "application/json",
    }
    const post = (body: string) => fetch(url, { method: "POST", headers, body })
    try {
      expect((await fetch(url, { method: "POST", headers: origin, body: "{}" })).status).toBe(401)
      const status = (await (await fetch(url, { headers })).json()) as VideoStatus
      expect(status).toMatchObject({ supported: true, jobs: [] })
      expect((await post("{ nope")).status).toBe(400)
      expect((await post('{"action":"approve"}')).status).toBe(400)
      expect(install).not.toHaveBeenCalled()
      expect((await post('{"action":"install"}')).status).toBe(200)
      expect(audit.records()).toMatchObject([
        { event: "capability.consent", id: "video", version: "1.0.0", actor: "user" },
      ])
      expect((await post('{"action":"install_browser"}')).status).toBe(200)
      expect(install.mock.calls).toEqual([["video"], ["browser"]])
      expect(audit.records().at(-1)).toMatchObject({ id: "browser", actor: "user" })
      expect((await post('{"action":"cancel"}')).status).toBe(200)
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      await server.close()
    }
  })
})
