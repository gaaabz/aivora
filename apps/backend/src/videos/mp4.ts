import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs"
import type { PixelSize } from "../images/png.ts"

const BOX_HEADER = 8
const WIDE_BOX_HEADER = 16
const MAX_MOVIE_BYTES = 64 * 1024 * 1024
const BLANK = Buffer.alloc(1024 * 1024)
const FREE = Buffer.from("free")
const TOP_BOXES = new Set(["ftyp", "moov", "mdat", "moof", "mfra", "sidx", "ssix", "styp"])
const PRIVATE_BOXES = new Set(["udta", "meta", "uuid", "loci"])
const CONTAINERS = new Set(["trak", "mdia", "minf"])
const TRACK_KINDS = new Set(["vide", "soun"])
const SAMPLE_PATH = ["trak", "mdia", "minf", "stbl", "stsd"]
const HEVC_SAMPLES = new Set(["hvc1", "hev1", "dvh1", "dvhe"])

export interface Mp4Info extends PixelSize {
  readonly durationMs: number
}

interface Box {
  readonly type: string
  readonly at: number
  readonly start: number
  readonly end: number
}

type Read = (at: number, length: number) => Buffer

function walk(read: Read, start: number, end: number) {
  const found: Box[] = []
  let at = start
  while (at + BOX_HEADER <= end) {
    const head = read(at, Math.min(WIDE_BOX_HEADER, end - at))
    const declared = head.readUInt32BE(0)
    const wide = declared === 1
    const header = wide ? WIDE_BOX_HEADER : BOX_HEADER
    if (at + header > end) break
    const size = wide ? Number(head.readBigUInt64BE(8)) : declared === 0 ? end - at : declared
    if (size < header || at + size > end) break
    found.push({
      type: head.toString("latin1", 4, 8),
      at,
      start: at + header,
      end: at + size,
    })
    at += size
  }
  return { found, complete: at === end }
}

function boxes(data: Buffer, start: number, end: number): readonly Box[] {
  return walk((at, length) => data.subarray(at, at + length), start, end).found
}

function durationOf(data: Buffer, { start }: Box): number {
  const long = data.readUInt8(start) === 1
  const scale = data.readUInt32BE(start + (long ? 20 : 12))
  const units = long ? Number(data.readBigUInt64BE(start + 24)) : data.readUInt32BE(start + 16)
  return Math.round((units / scale) * 1000)
}

function shownSize(data: Buffer, { end }: Box): PixelSize {
  const width = data.readUInt16BE(end - 8)
  const height = data.readUInt16BE(end - 4)
  const turned = data.readInt32BE(end - 44) === 0 && data.readInt32BE(end - 40) !== 0
  return turned ? { width: height, height: width } : { width, height }
}

export function mp4Info(data: Buffer): Mp4Info | undefined {
  try {
    const top = boxes(data, 0, data.length)
    const movie = top.find(({ type }) => type === "moov")
    if (top[0]?.type !== "ftyp" || movie === undefined) return undefined
    const parts = boxes(data, movie.start, movie.end)
    const header = parts.find(({ type }) => type === "mvhd")
    if (header === undefined) return undefined
    const durationMs = durationOf(data, header)
    const size = parts
      .filter(({ type }) => type === "trak")
      .flatMap((track) => boxes(data, track.start, track.end))
      .filter(({ type }) => type === "tkhd")
      .map((track) => shownSize(data, track))
      .find(({ width, height }) => width > 0 && height > 0)
    return size === undefined || !(durationMs > 0) || !Number.isFinite(durationMs)
      ? undefined
      : { ...size, durationMs }
  } catch {
    return undefined
  }
}

function reader(fd: number): Read {
  return (at, length) => {
    const data = Buffer.alloc(length)
    if (readSync(fd, data, 0, length, at) !== length) throw new Error("the file is cut")
    return data
  }
}

function headOf(read: Read, top: readonly Box[]): Buffer | undefined {
  const start = top[0]
  const movie = top.find(({ type }) => type === "moov")
  if (start?.type !== "ftyp" || movie === undefined) return undefined
  const parts = [start, movie].map(({ at, end }) => ({ at, length: end - at }))
  if (parts.some(({ length }) => length > MAX_MOVIE_BYTES)) return undefined
  return Buffer.concat(parts.map(({ at, length }) => read(at, length)))
}

function infoOf(read: Read, top: readonly Box[]): Mp4Info | undefined {
  const head = headOf(read, top)
  return head === undefined ? undefined : mp4Info(head)
}

export function mp4FileInfo(file: string): Mp4Info | undefined {
  const fd = openSync(file, "r")
  try {
    const read = reader(fd)
    return infoOf(read, walk(read, 0, fstatSync(fd).size).found)
  } finally {
    closeSync(fd)
  }
}

export function isHevcFile(file: string): boolean {
  const fd = openSync(file, "r")
  try {
    const read = reader(fd)
    const head = headOf(read, walk(read, 0, fstatSync(fd).size).found)
    if (head === undefined) return false
    let level = boxes(head, 0, head.length).filter(({ type }) => type === "moov")
    for (const wanted of SAMPLE_PATH) {
      level = level
        .flatMap(({ start, end }) => boxes(head, start, end))
        .filter(({ type }) => type === wanted)
    }
    return level.some(({ start }) =>
      HEVC_SAMPLES.has(head.toString("latin1", start + 12, start + 16)),
    )
  } catch {
    return false
  } finally {
    closeSync(fd)
  }
}

function trackKind(data: Buffer, track: Box): string | undefined {
  const handler = boxes(data, track.start, track.end)
    .filter(({ type }) => type === "mdia")
    .flatMap((media) => boxes(data, media.start, media.end))
    .find(({ type }) => type === "hdlr")
  return handler === undefined
    ? undefined
    : data.toString("latin1", handler.start + 8, handler.start + 12)
}

function eraseMetadata(data: Buffer, start: number, end: number): void {
  for (const box of boxes(data, start, end)) {
    const kind = box.type === "trak" ? trackKind(data, box) : undefined
    if (PRIVATE_BOXES.has(box.type) || (kind !== undefined && !TRACK_KINDS.has(kind))) {
      FREE.copy(data, box.at + 4)
      data.fill(0, box.start, box.end)
    } else if (CONTAINERS.has(box.type)) {
      eraseMetadata(data, box.start, box.end)
    }
  }
}

export function cleanMp4File(file: string): Mp4Info | undefined {
  const fd = openSync(file, "r+")
  try {
    const read = reader(fd)
    const { found, complete } = walk(read, 0, fstatSync(fd).size)
    const [movie, ...more] = found.filter(({ type }) => type === "moov")
    if (!complete || movie === undefined || more.length > 0) return undefined
    if (movie.end - movie.at > MAX_MOVIE_BYTES) return undefined
    const data = read(movie.at, movie.end - movie.at)
    eraseMetadata(data, movie.start - movie.at, data.length)
    writeSync(fd, data, 0, data.length, movie.at)
    for (const box of found.filter(({ type }) => !TOP_BOXES.has(type))) {
      writeSync(fd, FREE, 0, FREE.length, box.at + 4)
      for (let at = box.start; at < box.end; at += BLANK.length) {
        writeSync(fd, BLANK, 0, Math.min(BLANK.length, box.end - at), at)
      }
    }
    return infoOf(read, found)
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}
