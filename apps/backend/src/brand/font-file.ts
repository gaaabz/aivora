import { brotliDecompressSync } from "node:zlib"
import { BRAND_LIMITS, isFontFamily } from "@aivora/contracts"

export type FontFormat = "ttf" | "otf" | "woff2"

export interface FontFile {
  readonly format: FontFormat
  readonly family: string
  readonly weight: string
  readonly style: "normal" | "italic"
}

const MAX_UNPACKED = 40 * 1024 * 1024
const MAX_TABLES = 128
const REQUIRED = ["cmap", "head", "hhea", "hmtx", "maxp", "name"]
const KNOWN_TAGS =
  "cmap,head,hhea,hmtx,maxp,name,OS/2,post,cvt ,fpgm,glyf,loca,prep,CFF ,VORG,EBDT,EBLC,gasp,hdmx,kern,LTSH,PCLT,VDMX,vhea,vmtx,BASE,GDEF,GPOS,GSUB,EBSC,JSTF,MATH,CBDT,CBLC,COLR,CPAL,SVG ,sbix,acnt,avar,bdat,bloc,bsln,cvar,fdsc,feat,fmtx,fvar,gvar,hsty,just,lcar,mort,morx,opbd,prop,trak,Zapf,Silf,Glat,Gloc,Feat,Sill".split(
    ",",
  )

type Tables = ReadonlyMap<string, Buffer>

function slice(data: Buffer, start: number, length: number): Buffer {
  if (start < 0 || length < 0 || start + length > data.length) throw new Error("out of the file")
  return data.subarray(start, start + length)
}

function plainTables(data: Buffer): Tables {
  const count = data.readUInt16BE(4)
  if (count === 0 || count > MAX_TABLES) throw new Error("too many tables")
  const tables = new Map<string, Buffer>()
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16
    tables.set(
      data.toString("latin1", at, at + 4),
      slice(data, data.readUInt32BE(at + 8), data.readUInt32BE(at + 12)),
    )
  }
  return tables
}

function packedTables(data: Buffer): Tables {
  if (data.readUInt32BE(8) !== data.length) throw new Error("incomplete file")
  const count = data.readUInt16BE(12)
  if (count === 0 || count > MAX_TABLES) throw new Error("too many tables")
  let at = 48
  const number = (): number => {
    let value = 0
    for (let index = 0; index < 5; index += 1) {
      const byte = data.readUInt8(at)
      at += 1
      value = value * 128 + (byte & 127)
      if (byte < 128) return value
    }
    throw new Error("wrong number")
  }
  const entries = Array.from({ length: count }, () => {
    const flags = data.readUInt8(at)
    at += 1
    const known = flags & 63
    const tag = known === 63 ? data.toString("latin1", at, at + 4) : (KNOWN_TAGS[known] ?? "")
    if (known === 63) at += 4
    const length = number()
    const outline = tag === "glyf" || tag === "loca"
    const transformed = outline ? flags >> 6 !== 3 : flags >> 6 !== 0
    return { tag, length: transformed ? number() : length }
  })
  const unpacked = brotliDecompressSync(slice(data, at, data.readUInt32BE(20)), {
    maxOutputLength: MAX_UNPACKED,
  })
  const tables = new Map<string, Buffer>()
  let from = 0
  for (const { tag, length } of entries) {
    tables.set(tag, slice(unpacked, from, length))
    from += length
  }
  return tables
}

function nameOf(table: Buffer, wanted: number): string | undefined {
  const count = table.readUInt16BE(2)
  const texts = table.readUInt16BE(4)
  const found: { readonly rank: number; readonly text: string }[] = []
  for (let index = 0; index < count; index += 1) {
    const at = 6 + index * 12
    if (table.readUInt16BE(at + 6) !== wanted) continue
    const platform = table.readUInt16BE(at)
    const raw = slice(table, texts + table.readUInt16BE(at + 10), table.readUInt16BE(at + 8))
    if (platform === 1) found.push({ rank: 2, text: raw.toString("latin1") })
    else if (raw.length % 2 === 0) {
      const text = Buffer.from(raw).swap16().toString("utf16le")
      found.push({ rank: table.readUInt16BE(at + 4) === 0x409 ? 0 : 1, text })
    }
  }
  return found.sort((one, other) => one.rank - other.rank)[0]?.text
}

function weightOf(tables: Tables): string {
  const axes = tables.get("fvar")
  if (axes !== undefined) {
    const start = axes.readUInt16BE(4)
    const size = axes.readUInt16BE(10)
    for (let index = 0; index < axes.readUInt16BE(8); index += 1) {
      const at = start + index * size
      if (axes.toString("latin1", at, at + 4) !== "wght") continue
      const from = Math.max(1, Math.round(axes.readInt32BE(at + 4) / 65536))
      const to = Math.min(1000, Math.round(axes.readInt32BE(at + 12) / 65536))
      return from < to ? `${from} ${to}` : String(from)
    }
  }
  const weight = tables.get("OS/2")?.readUInt16BE(4) ?? 400
  return String(weight >= 1 && weight <= 1000 ? weight : 400)
}

export function readFontFile(data: Buffer): FontFile | undefined {
  try {
    const mark = data.toString("latin1", 0, 4)
    const format =
      mark === "wOF2"
        ? "woff2"
        : mark === "OTTO"
          ? "otf"
          : mark === "\0\x01\0\0"
            ? "ttf"
            : undefined
    if (format === undefined) return undefined
    const tables = format === "woff2" ? packedTables(data) : plainTables(data)
    if (!REQUIRED.every((tag) => tables.has(tag))) return undefined
    if (!["glyf", "CFF ", "CFF2"].some((tag) => tables.has(tag))) return undefined
    if (tables.get("head")?.readUInt32BE(12) !== 0x5f0f3cf5) return undefined
    const names = tables.get("name") as Buffer
    const family = (nameOf(names, 16) ?? nameOf(names, 1) ?? "")
      .replace(/[^\p{L}\p{N} ._+-]/gu, "")
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .trim()
      .slice(0, BRAND_LIMITS.familyLength)
      .trim()
    if (!isFontFamily(family)) return undefined
    const italic = ((tables.get("OS/2")?.readUInt16BE(62) ?? 0) & 1) === 1
    return { format, family, weight: weightOf(tables), style: italic ? "italic" : "normal" }
  } catch {
    return undefined
  }
}
