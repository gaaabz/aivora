import { describe, expect, it } from "vitest"

import { compareLayouts, layoutOf, usualNotices } from "../src/brand/compare.ts"
import { decodePng, type Raster } from "../src/brand/measure.ts"
import {
  numberedSheet,
  SHEET_LIMIT,
  type SheetPicture,
  samePicture,
  sheetPicture,
  sideBySide,
  thumbOf,
} from "../src/brand/side-by-side.ts"
import { pngSize } from "../src/images/png.ts"
import { type Paint, paintedPng } from "./lib/png.ts"

const CREAM = [255, 241, 222] as const
const RED = [224, 68, 43] as const
const TEAL = [16, 76, 74] as const
const PALETTE = ["#FFF1DE", "#E0442B", "#104C4A"]

const rasterOf = (width: number, height: number, paint: Paint): Raster =>
  decodePng(paintedPng(width, height, paint)) as Raster

function post({ footer = 480, seal = 400, copied = true } = {}): Raster {
  return rasterOf(540, 540, (x, y) => {
    if (copied && y >= footer) return TEAL
    return x >= seal && x < seal + 80 && y >= 40 && y < 120 ? RED : CREAM
  })
}

const layout = (raster: Raster) => layoutOf(raster, PALETTE)

describe("comparing a post with its recreation", () => {
  it("finds nothing to fix in an exact copy", () => {
    expect(compareLayouts(layout(post()), layout(post()))).toEqual({ differences: [], distance: 0 })
  })

  it("names the part that moved and the one that is missing, without any score", () => {
    const moved = compareLayouts(layout(post()), layout(post({ seal: 350 })))
    expect(moved.differences).toEqual([
      "La forma #E0442B: en la publicación x 800–960, y 80–240 (160×160 px); en la tuya x 700–860, y 80–240 (160×160 px).",
    ])
    const missing = compareLayouts(layout(post()), layout(post({ copied: false })))
    expect(missing.differences.join()).toContain("#104C4A")
    expect(missing.distance).toBeGreaterThan(moved.distance)
  })

  it("tells a new piece what nearly all the posts share", () => {
    const usual = [layout(post()), layout(post()), layout(post())]
    expect(usualNotices(usual, layout(post()))).toEqual([])
    expect(usualNotices(usual, layout(post({ copied: false }))).join()).toContain("#104C4A")
    expect(usualNotices(usual.slice(1), layout(post({ copied: false })))).toEqual([])
  })

  it("shows both pictures in one and recognises a copy of the original", () => {
    const { width, height } = pngSize(sideBySide(post(), post({ seal: 300 }))) ?? {}
    expect(width).toBeGreaterThan(height ?? 0)
    const ramp: Paint = (x, y) => [(x * 7) % 256, (y * 5) % 256, ((x + y) * 3) % 256]
    const photo = thumbOf(rasterOf(300, 300, ramp))
    expect(samePicture(photo, thumbOf(rasterOf(300, 300, ramp)))).toBe(true)
    expect(samePicture(photo, thumbOf(post()))).toBe(false)
  })

  it("puts several pictures in one numbered sheet, small enough to send", () => {
    const noise: Paint = (x, y) => [(x * 7919 + y * 104729) % 256, (x * y) % 256, (x ^ y) % 256]
    const story = sheetPicture(rasterOf(540, 960, noise), SHEET_LIMIT) as SheetPicture
    const sheet = numberedSheet(Array.from({ length: SHEET_LIMIT }, () => story))
    expect(sheet.length).toBeLessThan(3_900_000)
    const { width, height, data, channels } = decodePng(sheet) as Raster
    expect(width).toBe(story.width * 3 + 48)
    expect(height).toBe((story.height + 48) * 2 + 24)
    const lit = (left: number) => {
      const found: number[] = []
      for (let y = 0; y < 48; y += 1) {
        for (let x = left; x < left + 48; x += 1) {
          if ((data[(y * width + x) * channels] as number) > 200) found.push(y * 48 + x - left)
        }
      }
      return found
    }
    expect(lit(0).length).toBeGreaterThan(0)
    expect(lit(0)).not.toEqual(lit(story.width + 24))
  })

  it("leaves out a picture that would be too small to read", () => {
    expect(
      sheetPicture(
        rasterOf(1500, 200, () => CREAM),
        SHEET_LIMIT,
      ),
    ).toBeUndefined()
    expect(
      sheetPicture(
        rasterOf(100, 100, () => CREAM),
        SHEET_LIMIT,
      ),
    ).toMatchObject({ width: 100 })
  })
})
