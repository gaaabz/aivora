const NAME = (family: string): Buffer => {
  const text = Buffer.from(family, "utf16le").swap16()
  const header = Buffer.alloc(18)
  header.writeUInt16BE(1, 2)
  header.writeUInt16BE(18, 4)
  header.writeUInt16BE(3, 6)
  header.writeUInt16BE(1, 8)
  header.writeUInt16BE(0x409, 10)
  header.writeUInt16BE(1, 12)
  header.writeUInt16BE(text.length, 14)
  return Buffer.concat([header, text])
}

function words(...values: readonly number[]): Buffer {
  const data = Buffer.alloc(values.length * 2)
  for (const [at, value] of values.entries()) data.writeUInt16BE(value & 0xffff, at * 2)
  return data
}

function cmapOf(codes: readonly number[]): Buffer {
  const short = codes.flatMap((code, at) => (code < 0xffff ? [[code, at + 1 - code] as const] : []))
  const segments = [...short, [0xffff, 1] as const]
  const ends = segments.map(([code]) => code)
  const [none, size] = [segments.map(() => 0), segments.length * 2]
  const small = words(
    ...[4, 16 + size * 4, 0, size, 0, 0, 0, ...ends, 0, ...ends],
    ...[...segments.map(([, delta]) => delta), ...none],
  )
  const wide = Buffer.alloc(16 + codes.length * 12)
  wide.writeUInt16BE(12, 0)
  wide.writeUInt32BE(wide.length, 4)
  wide.writeUInt32BE(codes.length, 12)
  for (const [at, code] of codes.entries()) {
    wide.writeUInt32BE(code, 16 + at * 12)
    wide.writeUInt32BE(code, 20 + at * 12)
    wide.writeUInt32BE(at + 1, 24 + at * 12)
  }
  const header = words(0, 2, 3, 1, 0, 20, 3, 10, 0, 20 + small.length)
  return Buffer.concat([header, small, wide])
}

export function ttfOf(
  family: string,
  weight = 400,
  widths: Readonly<Record<string, number>> = {},
): Buffer {
  const glyphs = Object.entries(widths)
    .map(([char, width]) => ({ code: char.codePointAt(0) ?? 0, width }))
    .sort((one, other) => one.code - other.code)
  const drawn = glyphs.length > 0
  const hhea = Buffer.alloc(36)
  if (drawn) hhea.writeUInt16BE(glyphs.length + 1, 34)
  const head = Buffer.alloc(54)
  head.writeUInt32BE(0x5f0f3cf5, 12)
  const os2 = Buffer.alloc(78)
  os2.writeUInt16BE(weight, 4)
  if (drawn) {
    os2.writeInt16BE(500, 2)
    os2.writeUInt16BE(800, 74)
    os2.writeUInt16BE(200, 76)
  }
  const tables: readonly (readonly [string, Buffer])[] = [
    ["OS/2", os2],
    ["cmap", drawn ? cmapOf(glyphs.map(({ code }) => code)) : Buffer.alloc(4)],
    ["glyf", Buffer.alloc(4)],
    ["head", head],
    ["hhea", hhea],
    ["hmtx", drawn ? words(0, 0, ...glyphs.flatMap(({ width }) => [width, 0])) : Buffer.alloc(4)],
    ["maxp", Buffer.alloc(6)],
    ["name", NAME(family)],
  ]
  const directory = Buffer.alloc(12 + tables.length * 16)
  directory.writeUInt32BE(0x00010000, 0)
  directory.writeUInt16BE(tables.length, 4)
  let at = directory.length
  for (const [index, [tag, data]] of tables.entries()) {
    const entry = 12 + index * 16
    directory.write(tag, entry, "latin1")
    directory.writeUInt32BE(at, entry + 8)
    directory.writeUInt32BE(data.length, entry + 12)
    at += data.length
  }
  return Buffer.concat([directory, ...tables.map(([, data]) => data)])
}
