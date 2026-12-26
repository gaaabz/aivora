import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AgentToolError } from "../src/agent-tools/agent-tool.ts"
import type { DesignRender, RenderDesign } from "../src/designs/design-renderer.ts"
import { readDesignSource } from "../src/designs/design-source.ts"
import { createDesignStudio } from "../src/designs/design-studio.ts"
import { pngOf } from "./lib/png.ts"
import { fakeSuite } from "./lib/video-suite.ts"

const SIGNAL = new AbortController().signal
const MARKUP = { html: "<p>Hola</p>", css: "p{color:#fff}" }

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-design-studio-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const good: RenderDesign = async () => ({
  png: pngOf(1080, 1350),
  preview: Buffer.from("preview"),
})

const untilAborted: RenderDesign = (_request, signal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason))
  })

function studio(render: RenderDesign, suite = fakeSuite()) {
  return createDesignStudio({
    dir,
    suite,
    render,
    images: {
      find: (clientId, id) =>
        clientId === "sol" && id === "one"
          ? { id: "one", type: "image", mime: "image/png", width: 1, height: 1 }
          : undefined,
    },
  })
}

const request = (html = MARKUP.html) =>
  ({ clientId: "sol", size: "1080x1350", html, css: MARKUP.css }) as const

const jobsLeft = () =>
  existsSync(join(dir, "design-jobs")) ? readdirSync(join(dir, "design-jobs")) : []

describe("the design studio", () => {
  it("stores the image with the source that made it, only for its client", async () => {
    let seen: DesignRender | undefined
    const target = studio(async (input, signal) => {
      seen = input
      return good(input, signal)
    })
    const { image, preview } = await target.create(request('<img src="one">'), SIGNAL)
    expect(image).toMatchObject({ type: "image", mime: "image/png", width: 1080, height: 1350 })
    expect(preview.toString()).toBe("preview")
    expect([...(seen?.images ?? [])]).toEqual([["one", join(dir, "media/sol/one.png")]])
    expect(target.source("sol", image.id)).toEqual({
      html: '<img src="one">',
      css: MARKUP.css,
      width: 1080,
      height: 1350,
    })
    expect(target.source("luna", image.id)).toBeUndefined()
    expect(target.source("sol", "../clients")).toBeUndefined()
    expect(jobsLeft()).toEqual([])
  })

  it("stores nothing when a check fails, the size is wrong or an image is foreign", async () => {
    const failing = studio(async () => {
      throw new AgentToolError("check_failed", "El texto «Hola» se sale del lienzo.")
    })
    await expect(failing.create(request(), SIGNAL)).rejects.toMatchObject({ code: "check_failed" })
    const wrong = studio(async () => ({ png: pngOf(10, 10), preview: Buffer.from("") }))
    await expect(wrong.create(request(), SIGNAL)).rejects.toMatchObject({ code: "invalid_image" })
    await expect(studio(good).create(request('<img src="other">'), SIGNAL)).rejects.toMatchObject({
      code: "unknown_media",
      field: "html",
    })
    expect(existsSync(join(dir, "media"))).toBe(false)
    expect(jobsLeft()).toEqual([])
  })

  it("says that the browser is missing before it starts", async () => {
    const render = vi.fn(good)
    const target = studio(
      render,
      fakeSuite({
        designTools: () => {
          throw new AgentToolError("browser_missing", "Falta instalar el navegador.")
        },
      }),
    )
    await expect(target.create(request(), SIGNAL)).rejects.toMatchObject({
      code: "browser_missing",
    })
    expect(render).not.toHaveBeenCalled()
  })

  it("draws one at a time, stops when asked and leaves no folder", async () => {
    mkdirSync(join(dir, "design-jobs", "old"), { recursive: true })
    let active = 0
    let most = 0
    const target = studio(async (input, signal) => {
      active += 1
      most = Math.max(most, active)
      try {
        return await untilAborted(input, signal)
      } finally {
        active -= 1
      }
    })
    const first = new AbortController()
    const ended = Promise.allSettled([
      target.create(request(), first.signal),
      target.create(request(), SIGNAL),
    ])
    await vi.waitFor(() => expect(active).toBe(1))
    expect(jobsLeft()).not.toContain("old")
    first.abort(new Error("stop"))
    await target.close()
    expect((await ended).map(({ status }) => status)).toEqual(["rejected", "rejected"])
    expect(most).toBe(1)
    expect(jobsLeft()).toEqual([])
  })
})

describe("a stored design", () => {
  const store = (body: string) => {
    mkdirSync(join(dir, "media", "sol"), { recursive: true })
    writeFileSync(join(dir, "media", "sol", "one.source.json"), body)
  }

  it.each([
    "nada",
    "{}",
    JSON.stringify({ ...MARKUP, width: "1080", height: 1350 }),
    JSON.stringify({ ...MARKUP, html: "a".repeat(60_001), width: 1080, height: 1350 }),
    JSON.stringify({ ...MARKUP, javascript: 1, width: 1080, height: 1920 }),
    JSON.stringify({ ...MARKUP, javascript: "a".repeat(60_001), width: 1080, height: 1920 }),
  ])("is not read when it is damaged: %.40s", (body) => {
    store(body)
    expect(readDesignSource(dir, "sol", "one")).toBeUndefined()
  })
})
