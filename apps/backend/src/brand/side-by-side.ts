import { encodePng, type PixelSize } from "../images/png.ts"
import type { Raster } from "./measure.ts"

const HEIGHT = 900
const GAP = 24
const GAP_TONE = 128
const THUMB: PixelSize = { width: 24, height: 24 }
const SAME_PICTURE = 14

export function reduced(raster: Raster, { width, height }: PixelSize): Buffer {
  const { channels, data } = raster
  const small = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    const top = Math.floor((y * raster.height) / height)
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * raster.height) / height))
    for (let x = 0; x < width; x += 1) {
      const left = Math.floor((x * raster.width) / width)
      const right = Math.max(left + 1, Math.floor(((x + 1) * raster.width) / width))
      const count = (bottom - top) * (right - left)
      for (let part = 0; part < 3; part += 1) {
        let sum = 0
        for (let row = top; row < bottom; row += 1) {
          for (let column = left; column < right; column += 1) {
            const at = (row * raster.width + column) * channels
            sum += data[at + (channels === 1 ? 0 : part)] as number
          }
        }
        small[(y * width + x) * 3 + part] = Math.round(sum / count)
      }
    }
  }
  return small
}

export interface Thumb {
  readonly ratio: number
  readonly tones: Buffer
}

export function thumbOf(raster: Raster): Thumb {
  return { ratio: raster.width / raster.height, tones: reduced(raster, THUMB) }
}

export function samePicture(one: Thumb, other: Thumb): boolean {
  if (Math.abs(one.ratio / other.ratio - 1) > 0.03) return false
  const change = one.tones.reduce(
    (sum, tone, at) => sum + Math.abs(tone - (other.tones[at] as number)),
    0,
  )
  return change / one.tones.length <= SAME_PICTURE
}

export const SHEET_LIMIT = 6
const COLUMNS = 3
const NARROW_CELL = 480
const WIDE_CELL = 720
const CELL_RATIO = 1.25
const LEGIBLE_SIDE = 200
const TONE_BITS = 0xf8
const DIGITS = [
  "010110010010111",
  "111001111100111",
  "111001111001111",
  "101101111001001",
  "111100111001111",
  "111100111101111",
]
const DOT = 8
const BAND = DOT * 6

export interface SheetPicture extends PixelSize {
  readonly rgb: Buffer
}

function opaque(raster: Raster): Raster {
  if (raster.channels !== 4) return raster
  const { width, height, data } = raster
  const flat = Buffer.alloc(width * height * 3)
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const share = (data[pixel * 4 + 3] as number) / 255
    for (let part = 0; part < 3; part += 1) {
      const tone = data[pixel * 4 + part] as number
      flat[pixel * 3 + part] = Math.round(tone * share + GAP_TONE * (1 - share))
    }
  }
  return { width, height, channels: 3, data: flat }
}

export function sheetPicture(raster: Raster, count: number): SheetPicture | undefined {
  const cell = count < COLUMNS ? WIDE_CELL : NARROW_CELL
  const scale = Math.min(1, cell / raster.width, (cell * CELL_RATIO) / raster.height)
  const size = {
    width: Math.max(1, Math.round(raster.width * scale)),
    height: Math.max(1, Math.round(raster.height * scale)),
  }
  if (scale < 1 && Math.min(size.width, size.height) < LEGIBLE_SIDE) return undefined
  return { ...size, rgb: reduced(opaque(raster), size) }
}

export function numberedSheet(pictures: readonly SheetPicture[]): Buffer {
  const cell = Math.max(BAND, ...pictures.map(({ width }) => width))
  const rows: (readonly SheetPicture[])[] = []
  for (let at = 0; at < pictures.length; at += COLUMNS) rows.push(pictures.slice(at, at + COLUMNS))
  const heights = rows.map((row) => BAND + Math.max(...row.map(({ height }) => height)))
  const columns = Math.min(COLUMNS, pictures.length)
  const width = columns * cell + (columns - 1) * GAP
  const height = heights.reduce((sum, tall) => sum + tall, (rows.length - 1) * GAP)
  const canvas = Buffer.alloc(width * height * 3, GAP_TONE)
  let top = 0
  for (const [line, row] of rows.entries()) {
    for (const [column, picture] of row.entries()) {
      const left = column * (cell + GAP)
      const digit = DIGITS[line * COLUMNS + column] ?? ""
      for (let y = 0; y < BAND; y += 1) {
        for (let x = 0; x < BAND; x += 1) {
          const dot = Math.floor(x / DOT) - 1
          const lit =
            dot >= 0 && dot < 3 && digit[Math.floor((y - DOT / 2) / DOT) * 3 + dot] === "1"
          canvas.fill(
            lit ? 255 : 0,
            ((top + y) * width + left + x) * 3,
            ((top + y) * width + left + x + 1) * 3,
          )
        }
      }
      for (let y = 0; y < picture.height; y += 1) {
        picture.rgb.copy(
          canvas,
          ((top + BAND + y) * width + left) * 3,
          y * picture.width * 3,
          (y + 1) * picture.width * 3,
        )
      }
    }
    top += (heights[line] as number) + GAP
  }
  for (let at = 0; at < canvas.length; at += 1) canvas[at] = (canvas[at] as number) & TONE_BITS
  return encodePng({ width, height }, canvas)
}

export function sideBySide(original: Raster, copy: Raster): Buffer {
  const pictures = [original, copy].map((raster) => {
    const width = Math.round((raster.width * HEIGHT) / raster.height)
    return { width, rgb: reduced(raster, { width, height: HEIGHT }) }
  })
  const width = pictures.reduce((sum, picture) => sum + picture.width, GAP)
  const canvas = Buffer.alloc(width * HEIGHT * 3, GAP_TONE)
  let from = 0
  for (const { width: wide, rgb } of pictures) {
    for (let y = 0; y < HEIGHT; y += 1) {
      rgb.copy(canvas, (y * width + from) * 3, y * wide * 3, (y + 1) * wide * 3)
    }
    from += wide + GAP
  }
  return encodePng({ width, height: HEIGHT }, canvas)
}
