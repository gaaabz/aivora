import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { MEDIA_READ_CHANNEL } from "../src/channels.ts"
import { answerImageFit, coverArea, type FittableImage } from "../src/image-fit.ts"
import { readMedia } from "../src/media.ts"

const TARGET = { clientId: "sol", id: "img-1", mime: "image/png" } as const

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-media-"))
  mkdirSync(join(dir, "media", "sol"), { recursive: true })
  writeFileSync(join(dir, "media", "sol", "img-1.png"), "image")
  writeFileSync(join(dir, "secret.png"), "secret")
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("the media channel", () => {
  it("uses one fixed channel", async () => {
    const calls: unknown[][] = []
    await createBridge(async (...args) => void calls.push(args)).readMedia(TARGET)
    expect(calls).toEqual([[MEDIA_READ_CHANNEL, TARGET]])
  })

  it("reads a video of the app and says when its file is missing", async () => {
    const video = { ...TARGET, mime: "video/mp4" }
    expect(await readMedia(dir, video)).toMatchObject({ refusal: { code: "unknown_media" } })
    writeFileSync(join(dir, "media", "sol", "img-1.mp4"), "video")
    const outcome = await readMedia(dir, video)
    expect(outcome).toMatchObject({ ok: true, mime: "video/mp4" })
    expect(outcome.ok && Buffer.from(outcome.data).toString()).toBe("video")
  })

  it("reads an image of the app and nothing else", async () => {
    const outcome = await readMedia(dir, TARGET)
    expect(outcome).toMatchObject({ ok: true, mime: "image/png" })
    expect(outcome.ok && Buffer.from(outcome.data).toString()).toBe("image")
    for (const target of [
      undefined,
      { ...TARGET, id: "../../secret" },
      { ...TARGET, clientId: ".." },
      { ...TARGET, mime: "constructor" },
    ]) {
      expect(await readMedia(dir, target)).toMatchObject({
        ok: false,
        refusal: { code: "malformed_request" },
      })
    }
    expect(await readMedia(dir, { ...TARGET, clientId: "luna" })).toMatchObject({
      refusal: { code: "unknown_media" },
    })
  })
})

describe("fitting an image", () => {
  function decoded(size: { width: number; height: number }, empty = false) {
    const calls: unknown[] = []
    const image: FittableImage = {
      isEmpty: () => empty,
      getSize: () => size,
      crop: (area) => {
        calls.push(area)
        return image
      },
      resize: (options) => {
        calls.push(options)
        return image
      },
      toPNG: () => Buffer.from("png"),
    }
    return { image, calls }
  }
  const CALL = { type: "image.fit", id: "1", data: "eA==", width: 1080, height: 1920 }

  it("cuts the centre in the target proportion", () => {
    const target = { width: 1080, height: 1080 }
    expect(coverArea({ width: 1200, height: 1000 }, target)).toEqual({
      x: 100,
      y: 0,
      width: 1000,
      height: 1000,
    })
  })

  it("answers its own message with the exact size", () => {
    const { image, calls } = decoded({ width: 941, height: 1672 })
    expect(answerImageFit(CALL, () => image)).toEqual({
      type: "image.fitted",
      id: "1",
      data: Buffer.from("png").toString("base64"),
    })
    expect(calls[1]).toEqual({ width: 1080, height: 1920, quality: "best" })
    expect(answerImageFit({ type: "browser.call", id: "1" }, () => image)).toBeUndefined()
  })

  it("answers without data what is not an image", () => {
    const failed = { type: "image.fitted", id: "1" }
    expect(answerImageFit(CALL, () => decoded({ width: 0, height: 0 }, true).image)).toEqual(failed)
    expect(answerImageFit({ ...CALL, width: 1e9 }, () => decoded(CALL).image)).toEqual(failed)
    expect(
      answerImageFit(CALL, () => {
        throw new Error("broken")
      }),
    ).toEqual(failed)
  })
})
