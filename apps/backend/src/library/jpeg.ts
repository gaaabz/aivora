import type { PixelSize } from "../images/png.ts"

const NOT_FRAMES = [0xc4, 0xc8, 0xcc]

export function jpegSize(data: Buffer): PixelSize | undefined {
  let at = 2
  while (at + 9 <= data.length && data[at] === 0xff) {
    const marker = data.readUInt8(at + 1)
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && !NOT_FRAMES.includes(marker)) {
      const height = data.readUInt16BE(at + 5)
      const width = data.readUInt16BE(at + 7)
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    if (marker === 0xd9 || marker === 0xda) return undefined
    at += 2 + data.readUInt16BE(at + 2)
  }
  return undefined
}
