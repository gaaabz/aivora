import { crc32, deflateSync } from "node:zlib"

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const END = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
const HEADER_BYTES = 33
const CHUNK_BYTES = 12
const KEPT_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "tRNS",
  "sRGB",
  "gAMA",
  "cHRM",
  "iCCP",
  "IDAT",
  "IEND",
])

export interface PixelSize {
  readonly width: number
  readonly height: number
}

export function pngSize(data: Buffer): PixelSize | undefined {
  if (data.length < HEADER_BYTES + END.length) return undefined
  if (!data.subarray(0, 8).equals(SIGNATURE) || data.toString("latin1", 12, 16) !== "IHDR") {
    return undefined
  }
  if (!data.subarray(-END.length).equals(END)) return undefined
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  return width > 0 && height > 0 ? { width, height } : undefined
}

export function isPng(data: Buffer): boolean {
  return data.subarray(0, SIGNATURE.length).equals(SIGNATURE)
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data])
  const framed = Buffer.alloc(body.length + 8)
  framed.writeUInt32BE(data.length, 0)
  body.copy(framed, 4)
  framed.writeUInt32BE(crc32(body), body.length + 4)
  return framed
}

export function encodePng({ width, height }: PixelSize, rgb: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = width * 3
  const packed = Buffer.alloc((row + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const to = y * (row + 1)
    packed[to] = 1
    for (let x = 0; x < row; x += 1) {
      const left = x < 3 ? 0 : (rgb[y * row + x - 3] as number)
      packed[to + 1 + x] = (rgb[y * row + x] as number) - left
    }
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(packed)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

export function cleanPng(data: Buffer): Buffer | undefined {
  if (!isPng(data)) return undefined
  const kept: Buffer[] = [SIGNATURE]
  let pixels = false
  let at = SIGNATURE.length
  while (at + CHUNK_BYTES <= data.length) {
    const end = at + CHUNK_BYTES + data.readUInt32BE(at)
    if (end > data.length) return undefined
    const type = data.toString("latin1", at + 4, at + 8)
    if (crc32(data.subarray(at + 4, end - 4)) !== data.readUInt32BE(end - 4)) return undefined
    if (KEPT_CHUNKS.has(type)) kept.push(data.subarray(at, end))
    if (type === "IDAT") pixels = true
    if (type === "IEND") return pixels ? Buffer.concat(kept) : undefined
    at = end
  }
  return undefined
}
