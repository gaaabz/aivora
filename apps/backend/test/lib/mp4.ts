export function box(type: string, ...parts: readonly Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const header = Buffer.alloc(8)
  header.writeUInt32BE(body.length + 8, 0)
  header.write(type, 4, "latin1")
  return Buffer.concat([header, body])
}

export function mp4Of(
  width: number,
  height: number,
  durationMs: number,
  extra: readonly Buffer[] = [],
): Buffer {
  const movie = Buffer.alloc(100)
  movie.writeUInt32BE(1000, 12)
  movie.writeUInt32BE(durationMs, 16)
  const track = Buffer.alloc(84)
  track.writeUInt16BE(width, 76)
  track.writeUInt16BE(height, 80)
  return Buffer.concat([
    box("ftyp", Buffer.from("isom")),
    box("moov", box("mvhd", movie), box("trak", box("tkhd", track)), ...extra),
    box("mdat", Buffer.alloc(8)),
  ])
}
