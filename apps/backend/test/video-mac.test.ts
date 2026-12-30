import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { BrandStore } from "../src/brand/brand-store.ts"
import { ClientsStore } from "../src/clients/clients-store.ts"
import { LibraryStore } from "../src/library/library-store.ts"
import { createMediaConverter, type MediaConverter } from "../src/library/media-converter.ts"
import { LotesStore } from "../src/lotes/lotes-store.ts"
import { composeVideo } from "../src/videos/composition.ts"
import { createHyperframesRenderer } from "../src/videos/hyperframes.ts"
import { groupMegabytes } from "../src/videos/process-group.ts"
import { createVideoStudio, type VideoStudio } from "../src/videos/video-studio.ts"
import { createVideoSuite, type VideoSuite } from "../src/videos/video-suite.ts"

const REAL = process.platform === "darwin" && process.env.AIVORA_REAL_VIDEO === "1"
const INSTALL_MS = 6 * 60_000
const WORK_MS = 5 * 60_000
const EVIDENCE = resolve("evidence")
const SIGNAL = new AbortController().signal
const NAVY = 60
const WHITE = 200
const TIMELINE = `const tl = gsap.timeline({ paused: true });
tl.fromTo("p", { y: -300 }, { y: 0, duration: 1 }, 0);
tl.set({}, {}, 2);
window.__timelines["main"] = tl;`
const CSS =
  ".s{position:absolute;inset:0;background:#112233}p{position:absolute;left:100px;top:700px;width:880px;margin:0;color:#ffffff;font-family:Montserrat;font-size:110px;line-height:1.2}"
const HTML = '<section class="s"><p>Pan recién hecho ñ á é</p></section>'

describe.skipIf(!REAL)("the real video tools on a Mac", { timeout: WORK_MS }, () => {
  let dir: string
  let client: string
  let clip: string
  let suite: VideoSuite
  let converter: MediaConverter
  let library: LibraryStore
  let studio: VideoStudio

  const processes = () =>
    execFileSync("/bin/ps", ["-axo", "pgid=,command="], { encoding: "utf8", maxBuffer: 2 ** 26 })
      .split("\n")
      .filter((line) => line.includes(dir))
  const allGone = () => vi.waitFor(() => expect(processes()).toEqual([]), { timeout: 10_000 })
  const chromeOpen = () =>
    vi.waitFor(
      () => {
        const open = processes()
        expect(studio.status().jobs[0]?.stage).toBe("rendering")
        expect(open.some((line) => line.includes("--type=renderer"))).toBe(true)
        return open
      },
      { timeout: WORK_MS, interval: 100 },
    )
  const stored = (id: string) => join(dir, "media", client, `${id}.mp4`)
  const jobsLeft = () => readdirSync(join(dir, "video-jobs"))
  const ffmpeg = (...args: readonly string[]) =>
    execFileSync(suite.tools().ffmpeg, ["-hide_banner", "-nostdin", "-v", "error", ...args], {
      maxBuffer: 2 ** 26,
    })
  const brightest = (file: string, second: number) =>
    ffmpeg(
      ...["-ss", String(second), "-i", file, "-frames:v", "1"],
      ...["-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
    ).reduce((most, value) => Math.max(most, value), 0)
  const loudness = (file: string) => {
    const report = join(dir, "loudness.txt")
    execFileSync(
      suite.tools().ffmpeg,
      [
        ...["-v", "error", "-nostdin", "-i", file, "-f", "null", "-af"],
        "ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=loudness.txt",
        "-",
      ],
      { cwd: dir },
    )
    return Number([...readFileSync(report, "utf8").matchAll(/r128\.I=(-?[\d.]+)/g)].at(-1)?.[1])
  }
  const projectOf = (name: string, javascript: string, change = (document: string) => document) => {
    const job = join(dir, name)
    const project = join(job, "project")
    const { document } = composeVideo({ html: HTML, css: CSS, javascript, seconds: 2 })
    mkdirSync(project, { recursive: true })
    copyFileSync(suite.tools().gsap, join(project, "gsap.min.js"))
    writeFileSync(join(project, "index.html"), change(document))
    return { job, project, tools: suite.tools(), scripted: true }
  }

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
      render: createHyperframesRenderer(),
      library,
      converter,
      brand: new BrandStore({ dir, clients }),
    })
  })

  afterAll(async () => {
    await studio?.close()
    await converter?.close()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it("installs every program, free to open", { timeout: INSTALL_MS }, async () => {
    expect(suite.install("video")).toBe(true)
    await vi.waitFor(() => expect(suite.status().install.state).not.toBe("installing"), {
      timeout: INSTALL_MS,
    })
    expect(suite.status()).toMatchObject({
      install: { state: "installed" },
      ffmpeg: { install: { state: "installed" } },
      speech: { supported: false },
    })
    const tools = suite.tools()
    const modules = join(dirname(tools.cli), "..", "..")
    const esbuild = join(modules, "@esbuild", `darwin-${process.arch}`, "bin", "esbuild")
    for (const [program, option, version] of [
      [tools.browser, "--version", "158.0.8127.107"],
      [tools.ffmpeg, "-version", "ffmpeg version 9.1"],
      [tools.ffprobe, "-version", "ffprobe version 9.1"],
      [esbuild, "--version", "0.28.2"],
    ] as const) {
      expect(execFileSync("/usr/bin/xattr", [program], { encoding: "utf8" })).not.toContain(
        "com.apple.quarantine",
      )
      if (process.arch === "arm64") execFileSync("/usr/bin/codesign", ["--verify", program])
      expect(execFileSync(program, [option], { encoding: "utf8" })).toContain(version)
    }
    const { browser, ffmpeg: editing, installedBytes } = suite.status()
    const engine = join(modules, "..")
    for (const [folder, bytes] of [
      [engine, installedBytes - editing.installedBytes],
      [join(dirname(tools.ffmpeg), ".."), editing.installedBytes],
      [join(dirname(tools.browser), ".."), browser.installedBytes],
    ] as const) {
      const files = readdirSync(folder, { recursive: true, withFileTypes: true })
      const kilobytes = execFileSync("/usr/bin/du", ["-skA", folder], { encoding: "utf8" })
      const real = Number.parseInt(kilobytes, 10) * 1024
      console.log(`${folder.replace(dir, "")}: ${real} bytes, ${bytes} declared`)
      expect(Math.abs(real - bytes)).toBeLessThan(200_000 + files.length * 1024)
    }
  })

  it("converts an HDR video of an iPhone", async () => {
    const mov = join(dir, "iPhone de prueba.mov")
    ffmpeg(
      ...["-f", "lavfi", "-i", "color=c=navy:s=720x1280:r=30:d=6"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:duration=6,volume=-20dB"],
      ...["-c:v", "libx265", "-x265-params", "log-level=error", "-preset", "ultrafast"],
      ...["-pix_fmt", "yuv420p10le", "-tag:v", "hvc1", "-color_primaries", "bt2020"],
      ...["-color_trc", "smpte2084", "-colorspace", "bt2020nc", "-c:a", "aac", mov],
    )
    const { file } = await library.made(client, "iPhone", undefined, (output) =>
      converter.video(mov, output, SIGNAL, () => undefined),
    )
    expect(file).toMatchObject({ type: "video", width: 720, height: 1280 })
    expect(brightest(stored(file.id), 1)).toBeLessThan(NAVY)
    clip = file.id
    await allGone()
  })

  it("cuts a video, evens its volume and draws a text", async () => {
    const video = studio.find(client, clip)
    if (video === undefined) throw new Error("the converted video is missing")
    const { file, drawing } = await studio.edit(
      {
        clientId: client,
        name: "Editado",
        clips: [{ video, start: 1, end: 5, focusX: 0.5, focusY: 0.5 }],
        fit: "crop",
        shape: "1:1",
        sound: "even",
        texts: {
          box: undefined,
          items: [
            { text: "Mañana", start: 0, end: 4, place: "center", size: "large", animation: "none" },
          ],
        },
      },
      SIGNAL,
    )
    expect(file).toMatchObject({ width: 1080, height: 1080 })
    expect(Math.abs((file.durationMs ?? 0) - 4000)).toBeLessThan(200)
    expect(drawing?.letter).toBe("Arial")
    expect(brightest(stored(file.id), 2)).toBeGreaterThan(WHITE)
    const [before, after] = [loudness(stored(clip)), loudness(stored(file.id))]
    console.log(`loudness: ${before} LUFS before, ${after} after`)
    expect(after - before).toBeGreaterThan(5)
    expect(Math.abs(after + 14)).toBeLessThan(3)
    copyFileSync(stored(file.id), join(EVIDENCE, `edited-${process.arch}.mp4`))
    expect(jobsLeft()).toEqual([])
    await allGone()
  })

  it("zooms, covers the picture with a photo and joins with a transition", async () => {
    const video = studio.find(client, clip)
    if (video === undefined) throw new Error("the converted video is missing")
    const photo = { type: "image", mime: "image/png", width: 1200, height: 1600 } as const
    ffmpeg(
      ...["-f", "lavfi", "-i", "color=c=white:s=1200x1600", "-frames:v", "1"],
      join(dir, "media", client, "photo.png"),
    )
    const focus = { focusX: 0.5, focusY: 0.5 }
    const { file, moves } = await studio.edit(
      {
        clientId: client,
        name: "Reel",
        clips: [
          { video, end: 2, ...focus },
          { video, start: 3, end: 5, ...focus, transition: "zoom" },
        ],
        fit: "crop",
        shape: "9:16",
        zooms: [
          { start: 0, end: 1, scale: 1.2, kind: "push" },
          { start: 3, end: 4, scale: 1.3, kind: "cut" },
        ],
        shots: [
          { media: { id: "photo", ...photo }, start: 1, end: 2, from: 0, place: "top", ...focus },
        ],
      },
      SIGNAL,
    )
    expect(file).toMatchObject({ width: 1080, height: 1920 })
    expect(Math.abs((file.durationMs ?? 0) - 4000)).toBeLessThan(200)
    expect(moves).toMatchObject({ zooms: { shown: 2 }, shots: { shown: 1 } })
    for (const second of [0.5, 2.2, 3.5]) {
      expect(brightest(stored(file.id), second)).toBeLessThan(NAVY)
    }
    expect(brightest(stored(file.id), 1.5)).toBeGreaterThan(WHITE)
    copyFileSync(stored(file.id), join(EVIDENCE, `dynamic-${process.arch}.mp4`))
    expect(jobsLeft()).toEqual([])
    await allGone()
  })

  it("creates a video in one group of processes, with the browser protected", async () => {
    const work = studio.create(
      {
        clientId: client,
        pieceId: "p1",
        seconds: 2,
        css: `${CSS}video{position:absolute;left:0;top:1000px;width:1080px;height:600px;object-fit:cover}`,
        html: `<section class="s"><p>Pan recién hecho ñ á é</p></section><video src="${clip}" data-start="0" data-duration="2" data-has-audio="true"></video>`,
        javascript: TIMELINE,
      },
      SIGNAL,
    )
    work.catch(() => undefined)
    const open = await Promise.race([chromeOpen(), work.then(() => [])])
    const browsers = open.filter((line) => line.includes("chrome-headless-shell"))
    const main = browsers.filter((line) => !line.includes("--type="))
    expect(main.length).toBeGreaterThan(0)
    for (const line of main) {
      expect(line).toContain("--use-mock-keychain")
      expect(line).toContain("--host-resolver-rules=MAP * ~NOTFOUND")
      expect(line).toContain("--proxy-server=http://blocked.invalid:1")
    }
    for (const line of open) expect(line).not.toContain("--no-sandbox")
    const groups = new Set(open.map((line) => Number.parseInt(line, 10)))
    expect(groups.size).toBe(1)
    const started = Date.now()
    const used = await groupMegabytes([...groups][0] ?? 0, SIGNAL)
    console.log(
      `memory: ${used} MB in ${open.length} processes, read in ${Date.now() - started} ms`,
    )
    expect(used).toBeGreaterThan(50)
    const video = await work
    expect(video).toMatchObject({ width: 1080, height: 1920 })
    expect(brightest(stored(video.id), 1.5)).toBeGreaterThan(WHITE)
    expect(loudness(stored(video.id))).toBeGreaterThan(-20)
    copyFileSync(stored(video.id), join(EVIDENCE, `created-${process.arch}.mp4`))
    expect(jobsLeft()).toEqual([])
    await allGone()
  })

  it("leaves no process after cancelling a video or an edit", async () => {
    const stop = new AbortController()
    const work = studio.create(
      { clientId: client, pieceId: "p2", seconds: 10, css: CSS, html: HTML },
      stop.signal,
    )
    work.catch(() => undefined)
    expect((await Promise.race([chromeOpen(), work.then(() => [])])).length).toBeGreaterThan(2)
    stop.abort(new Error("stopped"))
    await expect(work).rejects.toThrow("stopped")
    await allGone()
    await vi.waitFor(() => expect(jobsLeft()).toEqual([]), { timeout: 10_000 })

    const halt = new AbortController()
    const edit = converter.work(halt.signal, (media) =>
      media.run(["-v", "error", "-re", "-f", "lavfi", "-i", "color=d=300", "-f", "null", "-"]),
    )
    edit.catch(() => undefined)
    await vi.waitFor(() => expect(processes()).toHaveLength(1), { timeout: 10_000 })
    halt.abort()
    await expect(edit).rejects.toMatchObject({ code: "cancelled" })
    await allGone()
  })

  it("reaches no server while it renders, even without the policy of the page", async () => {
    let visits = 0
    const server = createServer((_request, response) => {
      visits += 1
      response.setHeader("Access-Control-Allow-Origin", "*")
      response.end("x")
    })
    server.on("upgrade", (_request, socket) => {
      visits += 1
      socket.destroy()
    })
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
    const { port } = server.address() as AddressInfo
    const attempts = `for (const host of ["127.0.0.1:${port}", "localhost:${port}"]) {
fetch("http://" + host + "/page").catch(() => {});
new Image().src = "http://" + host + "/image";
new WebSocket("ws://" + host + "/socket");
}
${TIMELINE}`
    const request = projectOf("open-job", attempts, (document) => {
      const open = document.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
      expect(open).not.toBe(document)
      return open
    })
    const reasons: string[] = []
    const attempt = (tools = request.tools) =>
      createHyperframesRenderer()({ ...request, tools }, SIGNAL, () => undefined).catch(
        (error: Error) => {
          reasons.push(error.message)
        },
      )
    await attempt()
    const cli = join(dir, "without-check.mjs")
    writeFileSync(
      cli,
      `import { pathToFileURL } from "node:url"
if (process.argv[2] === "check") {
  console.log('{"ok":true}')
  process.exit(0)
}
process.argv[1] = ${JSON.stringify(request.tools.cli)}
await import(pathToFileURL(process.argv[1]).href)
`,
    )
    await attempt({ ...request.tools, cli })
    console.log(`attempts to leave: ${JSON.stringify(reasons)}`)
    expect(visits).toBe(0)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain("ERR_PROXY_CONNECTION_FAILED")
    await fetch(`http://127.0.0.1:${port}/`)
    expect(visits).toBe(1)
    server.close()
    await allGone()
  })

  it("stops a video with JavaScript that takes too much memory", async () => {
    const greedy = `window.kept = [];
for (let block = 0; block < 26; block += 1) window.kept.push(new Uint8Array(2 ** 28).fill(block + 1));
${TIMELINE}`
    const started = Date.now()
    const seen: (readonly [number, number])[] = []
    const sampler = setInterval(() => {
      const report = execFileSync("/bin/ps", ["-axo", "rss=,command="], {
        encoding: "utf8",
        maxBuffer: 2 ** 26,
      })
      const own = report.split("\n").filter((line) => line.includes(dir))
      const kilobytes = own.reduce((sum, line) => sum + Number.parseInt(line, 10), 0)
      seen.push([Date.now() - started, Math.round(kilobytes / 1024)])
    }, 250)
    await expect(
      createHyperframesRenderer()(projectOf("greedy-job", greedy), SIGNAL, () => undefined),
    ).rejects.toMatchObject({
      code: "render_failed",
      message: expect.stringContaining("4 GB de memoria"),
    })
    clearInterval(sampler)
    const over = seen.filter(([, megabytes]) => megabytes > 4096)
    const peak = Math.max(...seen.map(([, megabytes]) => megabytes))
    console.log(
      `stopped after ${Date.now() - started} ms, peak ${peak} MB, over the limit ${JSON.stringify(over)}`,
    )
    console.log(`memory over time: ${JSON.stringify(seen.filter((_, at) => at % 8 === 0))}`)
    await allGone()
  })
})
