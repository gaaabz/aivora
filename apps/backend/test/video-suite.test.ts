import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  createVideoSuite,
  type SuitePins,
  systemOf,
  VIDEO_SUITE,
  type VideoSuiteOptions,
} from "../src/videos/video-suite.ts"

const BODY = Buffer.from("archive")
const ARTIFACT = {
  url: "https://registry.example.test/a.tgz",
  sha256: createHash("sha256").update(BODY).digest("hex"),
  bytes: BODY.length,
}
const CREDIT = { author: "Autor", sourceCode: "https://source.example.test" }
const PINS: SuitePins = {
  version: "1.0.0",
  builds: {
    "win32-x64": { version: "1.0.0", installedBytes: 10, packages: [] },
    "darwin-arm64": { version: "1.0.0-mac", installedBytes: 11, packages: [] },
  },
  ffmpeg: {
    ffmpegVersion: "9",
    builds: {
      "win32-x64": {
        ...CREDIT,
        version: "9",
        installedBytes: 7,
        license: "GPLv3",
        source: "ffmpeg.example.test",
        archives: [{ ...ARTIFACT, path: "" }],
      },
      "darwin-arm64": {
        ...CREDIT,
        version: "9-mac",
        installedBytes: 6,
        license: "GPLv3",
        source: "ffmpeg.example.test",
        archives: [
          { ...ARTIFACT, path: "bin" },
          { ...ARTIFACT, path: "bin" },
        ],
      },
    },
  },
  browser: {
    chromeVersion: "2",
    builds: {
      "win32-x64": { version: "2", installedBytes: 5, chrome: { ...ARTIFACT, path: "browser" } },
      "darwin-arm64": {
        version: "2-mac",
        installedBytes: 4,
        chrome: { ...ARTIFACT, path: "browser" },
      },
    },
    fonts: [
      {
        ...ARTIFACT,
        path: "fonts",
        file: "Inter.ttf",
        family: "Inter",
        weight: "400",
        style: "normal",
      },
    ],
    licenses: [{ ...ARTIFACT, path: "fonts", file: "Inter-OFL.txt" }],
  },
  speech: {
    version: "3",
    license: "MIT",
    builds: {
      "win32-x64": {
        version: "3",
        installedBytes: 3,
        source: "speech.example.test",
        engine: { ...ARTIFACT, ...CREDIT, path: "" },
      },
      "darwin-arm64": {
        version: "3-mac",
        installedBytes: 2,
        source: "speech.example.test",
        engine: { ...ARTIFACT, ...CREDIT, path: "" },
      },
    },
    model: { ...ARTIFACT, ...CREDIT, path: "models", file: "model.bin" },
    detector: { ...ARTIFACT, ...CREDIT, path: "models", file: "detector.bin" },
    font: { ...ARTIFACT, ...CREDIT, path: "fonts", file: "Bold.ttf" },
    fontLicense: { ...ARTIFACT, path: "fonts", file: "OFL.txt" },
  },
  packages: [{ ...ARTIFACT, path: "node_modules/hyperframes" }],
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-video-suite-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function suite(options: Partial<VideoSuiteOptions> = {}) {
  return createVideoSuite({
    dir,
    pins: PINS,
    env: { PATH: "" },
    system: "win32-x64",
    fetch: async () => new Response(BODY),
    extract: async (_archive, into) => writeFileSync(join(into, "file"), "x"),
    ...options,
  })
}

async function settled(target: ReturnType<typeof suite>) {
  await vi.waitFor(() => expect(target.status().install.state).not.toBe("installing"))
  return target.status().install
}

describe("the pinned video tools", () => {
  it("pins every download by exact address, size and sha256", () => {
    const { builds, fonts, licenses } = VIDEO_SUITE.browser
    const { model, detector, font, fontLicense } = VIDEO_SUITE.speech
    for (const { url, sha256, bytes, path } of [
      ...Object.values(builds).flatMap((build) => build?.chrome ?? []),
      ...fonts,
      ...licenses,
      ...Object.values(VIDEO_SUITE.ffmpeg.builds).flatMap((build) => build?.archives ?? []),
      ...Object.values(VIDEO_SUITE.speech.builds).flatMap((build) => build?.engine ?? []),
      ...[model, detector, font, fontLicense],
      ...Object.values(VIDEO_SUITE.builds).flatMap((build) => build?.packages ?? []),
      ...VIDEO_SUITE.packages,
    ]) {
      expect(url).toMatch(
        /^https:\/\/(registry\.npmjs\.org|storage\.googleapis\.com|github\.com\/GyanD\/codexffmpeg\/releases\/download\/9\.1|ffmpeg\.martin-riedl\.de\/download\/macos\/(arm64|amd64)\/\d+_9\.1|raw\.githubusercontent\.com\/(google\/fonts|JulietaUla\/Montserrat)\/[0-9a-f]{40}|github\.com\/ggml-org\/whisper\.cpp\/releases\/download\/v1\.9\.2|github\.com\/gaaabz\/aivora\/releases\/download\/whisper-cli-1\.9\.2-mac|huggingface\.co\/(ggerganov\/whisper\.cpp|ggml-org\/whisper-vad)\/resolve\/[0-9a-f]{40})\//,
      )
      expect(sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(bytes).toBeGreaterThan(0)
      expect(path).not.toContain("..")
    }
    for (const { family } of fonts) {
      expect(licenses.map(({ file }) => file)).toContain(`${family.replaceAll(" ", "")}-OFL.txt`)
    }
    expect(VIDEO_SUITE.packages.map(({ path }) => path)).toContain("node_modules/hyperframes")
  })

  it("keeps on Windows the folders and files of whoever already has the tools", () => {
    const { builds, browser, ffmpeg, speech, packages } = VIDEO_SUITE
    expect([
      builds["win32-x64"]?.version,
      browser.builds["win32-x64"]?.version,
      ffmpeg.builds["win32-x64"]?.version,
      speech.builds["win32-x64"]?.version,
      packages.length + (builds["win32-x64"]?.packages.length ?? 0),
    ]).toEqual(["0.10.63", "158.0.8127.107-1", "9.1", "1.9.2", 80])
  })

  it("gives each Mac its own programs, and none to a macOS that cannot open them", () => {
    for (const [arch, name] of [
      ["arm64", "arm64"],
      ["x64", "amd64"],
    ] as const) {
      const system = systemOf("darwin", arch, "22.0.0") ?? ""
      const browser = VIDEO_SUITE.browser.builds[system]
      const engine = VIDEO_SUITE.builds[system]
      const ffmpeg = VIDEO_SUITE.ffmpeg.builds[system]
      expect(browser?.chrome.url).toContain(`/mac-${arch}/`)
      expect(engine?.packages.map(({ path }) => path)).toEqual(
        ["@esbuild/darwin", "@img/sharp-darwin", "@img/sharp-libvips-darwin"].map(
          (path) => `node_modules/${path}-${arch}`,
        ),
      )
      expect(ffmpeg?.archives.map(({ url }) => url.split("/").at(-1))).toEqual([
        "ffmpeg.zip",
        "ffprobe.zip",
      ])
      for (const { url } of ffmpeg?.archives ?? []) expect(url).toContain(`/macos/${name}/`)
      const speech = VIDEO_SUITE.speech.builds[system]
      expect(speech?.engine.url).toContain(`/whisper-cli-1.9.2-mac-${arch}.tar.gz`)
      for (const build of [browser, engine, ffmpeg, speech]) expect(build?.version).toContain(arch)
    }
    expect(systemOf("darwin", "x64", "21.6.0")).toBeUndefined()
    expect(systemOf("win32", "x64", "10.0.26100")).toBe("win32-x64")
  })
})

describe("the video suite", () => {
  it("downloads nothing until it is asked to install", async () => {
    const fetched = vi.fn(async () => new Response(BODY))
    const target = suite({ fetch: fetched })
    expect(target.status().install).toEqual({ state: "absent" })
    expect(() => target.tools()).toThrow(expect.objectContaining({ code: "video_suite_missing" }))
    expect(fetched).not.toHaveBeenCalled()
    expect(target.install("video")).toBe(true)
    expect(target.install("browser")).toBe(false)
    expect(await settled(target)).toEqual({ state: "installed" })
    expect(fetched).toHaveBeenCalledTimes(5)
    expect(readdirSync(join(dir, "suites", "video"))).toEqual(["1.0.0"])
    expect(existsSync(join(dir, "suites", "video", "1.0.0", "download"))).toBe(false)
    expect(suite().status()).toMatchObject({
      install: { state: "installed" },
      browser: { install: { state: "installed" } },
    })
  })

  it("installs the browser alone and the videos reuse it", async () => {
    const fetched = vi.fn(async () => new Response(BODY))
    const target = suite({ fetch: fetched })
    expect(() => target.designTools()).toThrow(expect.objectContaining({ code: "browser_missing" }))
    expect(target.status().downloads).toHaveLength(5)
    target.install("browser")
    await vi.waitFor(() => expect(target.status().browser.install).toEqual({ state: "installed" }))
    const { fonts } = target.designTools()
    expect(readFileSync(join(fonts, "Inter.ttf"), "utf8")).toBe("archive")
    expect(readdirSync(fonts)).toEqual(["Inter-OFL.txt", "Inter.ttf"])
    expect(target.status().install).toEqual({ state: "absent" })
    expect(target.status().downloads).toHaveLength(3)
    expect(fetched).toHaveBeenCalledTimes(3)
    target.install("video")
    expect(await settled(target)).toEqual({ state: "installed" })
    expect(fetched).toHaveBeenCalledTimes(5)
  })

  it("downloads only FFmpeg for a video suite installed before it was included", async () => {
    const fetched = vi.fn(async () => new Response(BODY))
    const home = join(dir, "suites", "video", "1.0.0")
    mkdirSync(join(home, "browser"), { recursive: true })
    writeFileSync(join(home, "suite.json"), "{}")
    writeFileSync(join(home, "browser", "chrome-headless-shell.exe"), "")
    const target = suite({ fetch: fetched })
    expect(target.status()).toMatchObject({
      install: { state: "absent" },
      partial: true,
      installedBytes: 7,
      downloads: [{ name: "FFmpeg y FFprobe 9", legal: { license: "GPLv3" } }],
    })
    expect(() => target.tools()).toThrow(/FFmpeg y FFprobe 9/)
    target.install("video")
    expect(await settled(target)).toEqual({ state: "installed" })
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(target.status()).toMatchObject({
      partial: false,
      browser: { install: { state: "absent" } },
    })
  })

  it("installs FFmpeg alone and the videos reuse it", async () => {
    const fetched = vi.fn(async () => new Response(BODY))
    const target = suite({ fetch: fetched })
    expect(target.ffmpegTools()).toBeUndefined()
    target.install("ffmpeg")
    await vi.waitFor(() => expect(target.status().ffmpeg.install).toEqual({ state: "installed" }))
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(target.ffmpegTools()?.ffmpeg).toBe(
      join(dir, "suites", "ffmpeg", "9", "bin", "ffmpeg.exe"),
    )
    expect(target.status()).toMatchObject({ install: { state: "absent" }, partial: true })
    target.install("video")
    expect(await settled(target)).toEqual({ state: "installed" })
    expect(fetched).toHaveBeenCalledTimes(5)
  })

  it("installs the subtitles with the FFmpeg they need, and only on a ready computer", async () => {
    const fetched = vi.fn(async () => new Response(BODY))
    const bare = suite({ fetch: fetched, env: { SystemRoot: dir } })
    expect(() => bare.speechTools()).toThrow(expect.objectContaining({ code: "speech_missing" }))
    expect(bare.install("speech")).toBe(false)
    expect(bare.status().speech.install).toMatchObject({
      state: "failed",
      message: expect.stringContaining("Visual C++"),
    })
    expect(fetched).not.toHaveBeenCalled()

    mkdirSync(join(dir, "System32"))
    for (const name of ["vcruntime140", "vcruntime140_1", "msvcp140", "vcomp140"]) {
      writeFileSync(join(dir, "System32", `${name}.dll`), "")
    }
    expect(bare.status().speech.downloads).toHaveLength(5)
    expect(bare.install("speech")).toBe(true)
    await vi.waitFor(() => expect(bare.status().speech.install).toEqual({ state: "installed" }))
    expect(fetched).toHaveBeenCalledTimes(6)
    expect(bare.ffmpegTools()).toBeDefined()
    expect(bare.speechTools().model).toBe(join(dir, "suites", "speech", "3", "models", "model.bin"))
    expect(bare.status().speech.downloads).toHaveLength(4)
  })

  it("follows a redirect to the storage of the models and to no other host", async () => {
    const from = (location: string) =>
      suite({
        env: { SystemRoot: dir },
        fetch: async (url) =>
          String(url) === ARTIFACT.url
            ? new Response(null, { status: 302, headers: { location } })
            : new Response(BODY),
      })
    mkdirSync(join(dir, "System32"))
    for (const name of ["vcruntime140", "vcruntime140_1", "msvcp140", "vcomp140"]) {
      writeFileSync(join(dir, "System32", `${name}.dll`), "")
    }
    for (const [location, state] of [
      ["https://hf.co.evil.test/a", "failed"],
      ["https://evilhf.co/a", "failed"],
      ["https://objects.githubusercontent.com/a", "installed"],
    ] as const) {
      const target = from(location)
      target.install("speech")
      await vi.waitFor(() => expect(target.status().speech.install.state).toBe(state))
    }
  })

  it.each([
    ["another content", async () => new Response("ARCHIVE")],
    ["more bytes", async () => new Response("archive and more")],
    ["fewer bytes", async () => new Response("arch")],
    ["a refusal", async () => new Response("", { status: 404 })],
  ])("installs nothing after %s", async (_name, answer) => {
    const extract = vi.fn(async () => undefined)
    const target = suite({ fetch: answer, extract })
    target.install("video")
    expect(await settled(target)).toMatchObject({ state: "failed" })
    expect(extract).not.toHaveBeenCalled()
    expect(readdirSync(join(dir, "suites", "browser"))).toEqual([])
  })

  it("stops an installation and leaves nothing behind", async () => {
    const target = suite({
      extract: (_archive, _into, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason))
          if (signal.aborted) reject(signal.reason)
        }),
    })
    target.install("video")
    await target.cancel()
    expect(target.status().install).toEqual({ state: "absent" })
    expect(readdirSync(join(dir, "suites", "browser"))).toEqual([])
  })

  it("uses its own FFmpeg, never the one in PATH, and refuses another platform", async () => {
    const own = join(dir, "own")
    mkdirSync(own)
    for (const name of ["ffmpeg.exe", "ffprobe.exe"]) writeFileSync(join(own, name), "")
    const target = suite({ env: { PATH: own } })
    target.install("video")
    await settled(target)
    const bin = join(dir, "suites", "ffmpeg", "9", "bin")
    expect(target.tools()).toMatchObject({
      ffmpeg: join(bin, "ffmpeg.exe"),
      ffprobe: join(bin, "ffprobe.exe"),
    })
    const other = suite({ system: "linux-x64" })
    expect(other.install("video")).toBe(false)
    expect(() => other.tools()).toThrow(expect.objectContaining({ code: "video_unsupported" }))
  })

  it("offers everything on a Mac, in the folders of its processor", async () => {
    const fetched = vi.fn(async () => new Response(BODY))
    const mac = suite({ system: "darwin-arm64", fetch: fetched })
    expect(mac.status()).toMatchObject({
      supported: true,
      installedBytes: 21,
      browser: { supported: true, installedBytes: 4 },
      ffmpeg: {
        supported: true,
        installedBytes: 6,
        downloads: [{ name: "FFmpeg y FFprobe 9", bytes: 14, legal: { license: "GPLv3" } }],
      },
      speech: { supported: true, installedBytes: 8, install: { state: "absent" } },
    })
    expect(mac.status().speech.downloads[0]).toMatchObject({
      source: "speech.example.test",
      legal: { license: "MIT", author: "Autor" },
    })
    expect(mac.install("browser")).toBe(true)
    await vi.waitFor(() => expect(mac.status().browser.install).toEqual({ state: "installed" }))
    expect(fetched).toHaveBeenCalledTimes(3)
    expect(mac.designTools().browser).toBe(
      join(dir, "suites", "browser", "2-mac", "browser", "chrome-headless-shell"),
    )
    expect(mac.install("video")).toBe(true)
    expect(await settled(mac)).toEqual({ state: "installed" })
    expect(fetched).toHaveBeenCalledTimes(6)
    expect(readdirSync(join(dir, "suites", "video"))).toEqual(["1.0.0-mac"])
    expect(mac.tools().ffprobe).toBe(join(dir, "suites", "ffmpeg", "9-mac", "bin", "ffprobe"))
    expect(mac.install("speech")).toBe(true)
    await vi.waitFor(() => expect(mac.status().speech.install).toEqual({ state: "installed" }))
    expect(fetched).toHaveBeenCalledTimes(11)
    expect(mac.speechTools().cli).toBe(join(dir, "suites", "speech", "3-mac", "whisper-cli"))
  })
})
