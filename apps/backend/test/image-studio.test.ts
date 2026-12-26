import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import type { BrowserChannelPort } from "../src/browser-channel.ts"
import type { DrawImage } from "../src/images/codex-image.ts"
import { createImageFitter, type FitImage } from "../src/images/image-fitter.ts"
import { createImageStudio } from "../src/images/image-studio.ts"
import { pngSize } from "../src/images/png.ts"
import { pngOf } from "./lib/png.ts"

const REQUEST = {
  clientId: "sol",
  prompt: "Pan",
  size: "1080x1080",
  asset: "one single photo",
  texts: [],
  references: [],
} as const
const FIT: FitImage = async (_data, { width, height }) => pngOf(width, height)

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-images-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function files(): string[] {
  return readdirSync(join(dir, "media", "sol"))
}

describe("the image studio", () => {
  it("saves the exact pixels under the client and finds only its images", async () => {
    const studio = createImageStudio({ dir, draw: async () => pngOf(1254, 1254), fit: FIT })
    const image = await studio.generate(REQUEST, new AbortController().signal)
    expect(image).toMatchObject({ type: "image", mime: "image/png", width: 1080, height: 1080 })
    expect(files()).toEqual([`${image.id}.png`])
    expect(pngSize(readFileSync(join(dir, "media", "sol", `${image.id}.png`)))).toEqual({
      width: 1080,
      height: 1080,
    })
    expect(studio.find("sol", image.id)).toEqual(image)
    expect(studio.find("luna", image.id)).toBeUndefined()
    expect(studio.find("sol", "../sol")).toBeUndefined()
  })

  it.each<[string, DrawImage, FitImage]>([
    ["invalid_image", async () => Buffer.from("not an image"), FIT],
    ["invalid_image", async () => pngOf(1254, 1254).subarray(0, 40), FIT],
    ["invalid_image", async () => pngOf(1254, 1254), async () => undefined],
    ["invalid_image", async () => pngOf(1254, 1254), async () => pngOf(1079, 1080)],
    ["wrong_ratio", async () => pngOf(1536, 1024), FIT],
  ])("refuses with %s and saves nothing", async (code, draw, fit) => {
    const studio = createImageStudio({ dir, draw, fit })
    await expect(studio.generate(REQUEST, new AbortController().signal)).rejects.toMatchObject({
      code,
    })
    expect(files()).toEqual([])
  })

  it("makes one image at a time and lets a waiting one be cancelled", async () => {
    let active = 0
    let most = 0
    const releases: (() => void)[] = []
    const studio = createImageStudio({
      dir,
      fit: FIT,
      draw: async () => {
        active += 1
        most = Math.max(most, active)
        await new Promise<void>((resolve) => releases.push(resolve))
        active -= 1
        return pngOf(1254, 1254)
      },
    })
    const stopped = new AbortController()
    const { signal } = new AbortController()
    const first = studio.generate(REQUEST, signal)
    const second = studio.generate(REQUEST, stopped.signal)
    const third = studio.generate(REQUEST, signal)
    stopped.abort(new Error("stop"))
    await expect(second).rejects.toThrow("stop")
    expect(releases).toHaveLength(1)
    releases[0]?.()
    await first
    await expect.poll(() => releases.length).toBe(2)
    releases[1]?.()
    await third
    expect(most).toBe(1)
    expect(files()).toHaveLength(2)
  })

  it("leaves no file when it is stopped", async () => {
    const stopped = new AbortController()
    const studio = createImageStudio({
      dir,
      draw: async () => pngOf(1254, 1254),
      fit: async (data, size) => {
        stopped.abort(new Error("stop"))
        return FIT(data, size)
      },
    })
    await expect(studio.generate(REQUEST, stopped.signal)).rejects.toThrow("stop")
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(files()).toEqual([])
  })
})

describe("the image fitter", () => {
  function port(answer: (id: string) => unknown) {
    const listeners = new Set<(message: unknown) => void>()
    const value: BrowserChannelPort = {
      connected: true,
      send: (message) => {
        const { id } = message as { id: string }
        queueMicrotask(() => {
          for (const listener of [...listeners]) listener(answer(id))
        })
      },
      onMessage: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    return { value, listeners }
  }

  it("takes only its own answer and stops listening", async () => {
    const data = Buffer.from("fitted").toString("base64")
    const own = port((id) => ({ type: "image.fitted", id, data }))
    const size = { width: 1, height: 1 }
    expect(String(await createImageFitter(own.value)(Buffer.from("x"), size))).toBe("fitted")
    expect(own.listeners.size).toBe(0)
    const other = port(() => ({ type: "image.fitted", id: "other", data }))
    expect(await createImageFitter(other.value, 20)(Buffer.from("x"), size)).toBeUndefined()
  })
})
