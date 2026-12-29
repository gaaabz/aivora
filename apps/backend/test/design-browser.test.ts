import { execFileSync, spawnSync } from "node:child_process"
import { accessSync, constants, copyFileSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { withChromePage } from "../src/designs/chrome.ts"
import { createDesignRenderer } from "../src/designs/design-renderer.ts"
import { createDesignStudio } from "../src/designs/design-studio.ts"
import { createVideoSuite, type VideoSuite } from "../src/videos/video-suite.ts"

const REAL = process.platform === "darwin" && process.env.AIVORA_REAL_BROWSER === "1"
const INSTALL_MS = 5 * 60_000
const EVIDENCE = resolve("evidence")
const SIGNAL = new AbortController().signal

describe.skipIf(!REAL)("the real browser for designed images on a Mac", () => {
  let dir: string
  let suite: VideoSuite

  const state = () => suite.status().browser.install
  const processes = () =>
    execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8", maxBuffer: 2 ** 26 })
      .split("\n")
      .filter((line) => line.includes(dir))
  const allGone = () => vi.waitFor(() => expect(processes()).toEqual([]), { timeout: 10_000 })

  beforeAll(() => {
    const data = join(homedir(), "Library", "Application Support")
    mkdirSync(data, { recursive: true })
    dir = mkdtempSync(join(data, "Aivora de prueba "))
    suite = createVideoSuite({ dir })
  })

  afterAll(async () => {
    await suite?.cancel()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it("leaves nothing after a cancelled download", { timeout: INSTALL_MS }, async () => {
    expect(suite.install("browser")).toBe(true)
    await vi.waitFor(
      () => {
        const install = state()
        expect(install.state === "installing" && install.percent).toBeGreaterThan(1)
      },
      { timeout: 60_000, interval: 5 },
    )
    expect(readdirSync(join(dir, "suites", "browser"))).toHaveLength(1)
    await suite.cancel()
    expect(state()).toEqual({ state: "absent" })
    expect(readdirSync(join(dir, "suites", "browser"))).toEqual([])
  })

  it("installs the verified browser, signed and free to open", {
    timeout: INSTALL_MS,
  }, async () => {
    expect(suite.install("browser")).toBe(true)
    await vi.waitFor(() => expect(state().state).not.toBe("installing"), { timeout: INSTALL_MS })
    expect(state()).toEqual({ state: "installed" })
    const { browser } = suite.designTools()
    accessSync(browser, constants.X_OK)
    expect(execFileSync("/usr/bin/xattr", [browser], { encoding: "utf8" })).not.toContain(
      "com.apple.quarantine",
    )
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", browser])
    const signature = spawnSync("/usr/bin/codesign", ["-dvv", browser], { encoding: "utf8" })
    expect(signature.stderr).toContain("Authority=Developer ID Application: Google LLC")
    const kilobytes = execFileSync("/usr/bin/du", ["-skA", join(browser, "..", "..")], {
      encoding: "utf8",
    })
    const { installedBytes } = suite.status().browser
    expect(Math.abs(Number.parseInt(kilobytes, 10) * 1024 - installedBytes)).toBeLessThan(200_000)
  })

  it("creates a designed image and closes every process", async () => {
    const studio = createDesignStudio({
      dir,
      suite,
      images: { find: () => undefined },
      render: createDesignRenderer(),
    })
    const { image, used } = await studio.create(
      {
        clientId: "sol",
        size: "1080x1350",
        html: "<main><h1>Pan recién hecho</h1><p>Mañana, desde las 7:00 ñ á é</p></main>",
        css: "main{background:#112233;box-sizing:border-box;width:1080px;height:1350px;padding:200px 120px;color:#ffffff;font-family:Montserrat}h1{margin:0;font-size:120px;line-height:1.2}p{margin:60px 0 0;font-size:52px;line-height:1.4;font-family:Inter}",
      },
      SIGNAL,
    )
    expect(image).toMatchObject({ width: 1080, height: 1350 })
    expect(used?.families.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["Montserrat", "Inter"]),
    )
    mkdirSync(EVIDENCE, { recursive: true })
    copyFileSync(
      join(dir, "media", "sol", `${image.id}.png`),
      join(EVIDENCE, `design-${process.arch}.png`),
    )
    expect(readdirSync(join(dir, "design-jobs"))).toEqual([])
    await allGone()
  })

  it("reaches no server, and a stopped design leaves no process", async () => {
    let visits = 0
    const server = createServer((_request, response) => {
      visits += 1
      response.end()
    })
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
    const { port } = server.address() as AddressInfo
    const { browser } = suite.designTools()
    const stop = new AbortController()
    const work = withChromePage(
      { executable: browser, job: join(dir, "open-job") },
      stop.signal,
      async (page) => {
        for (const host of ["127.0.0.1", "localhost"]) {
          const answer = await page.call("Page.navigate", { url: `http://${host}:${port}/` })
          expect(answer.errorText).toBe("net::ERR_NAME_NOT_RESOLVED")
        }
        expect(processes().length).toBeGreaterThan(1)
        stop.abort(new Error("stopped"))
        await page.call("Page.enable")
      },
    )
    await expect(work).rejects.toThrow("stopped")
    await allGone()
    server.close()
    expect(visits).toBe(0)
  })
})
