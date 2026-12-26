import { inflateSync } from "node:zlib"
import { pngSize } from "../images/png.ts"
import { hexOf, labDistance, labOf, type Rgb, rgbOf, SAME_COLOR } from "./color.ts"

const MAX_SIDE = 4096
const SAMPLED_SIDE = 540
const REACH = 2
const FLAT_CHANGE = 6
const SOLID_CHANGE = 4
const MIN_SOLID = 0.5
const MIN_SHARE = 0.002
const MAX_COLORS = 10
const MAX_BINS = 600
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 6: 4 }

export interface Raster {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly data: Buffer
}

export interface MeasuredColor {
  readonly hex: string
  readonly share: number
  readonly flat: boolean
  readonly box: readonly [number, number, number, number]
}

export interface SharedColor {
  readonly hex: string
  readonly images: readonly string[]
  readonly share: number
}

export function decodePng(file: Buffer): Raster | undefined {
  const size = pngSize(file)
  const channels = CHANNELS[file[25] ?? -1]
  if (size === undefined || channels === undefined || file[24] !== 8 || file[28] !== 0) {
    return undefined
  }
  const { width, height } = size
  if (Math.max(width, height) > MAX_SIDE) return undefined
  const parts: Buffer[] = []
  for (let at = 8; at + 12 <= file.length; ) {
    const length = file.readUInt32BE(at)
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") {
      parts.push(file.subarray(at + 8, at + 8 + length))
    }
    at += 12 + length
  }
  const row = width * channels
  let packed: Buffer
  try {
    packed = inflateSync(Buffer.concat(parts), { maxOutputLength: (row + 1) * height })
  } catch {
    return undefined
  }
  if (packed.length !== (row + 1) * height) return undefined
  const data = Buffer.alloc(row * height)
  for (let y = 0; y < height; y += 1) {
    const filter = packed[y * (row + 1)] ?? 0
    if (filter > 4) return undefined
    const from = y * (row + 1) + 1
    const to = y * row
    for (let x = 0; x < row; x += 1) {
      const left = x >= channels ? (data[to + x - channels] as number) : 0
      const up = y > 0 ? (data[to + x - row] as number) : 0
      const corner = x >= channels && y > 0 ? (data[to + x - row - channels] as number) : 0
      let guess = 0
      if (filter === 1) guess = left
      else if (filter === 2) guess = up
      else if (filter === 3) guess = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - corner
        const nearLeft = Math.abs(p - left)
        const nearUp = Math.abs(p - up)
        const nearCorner = Math.abs(p - corner)
        guess =
          nearLeft <= nearUp && nearLeft <= nearCorner ? left : nearUp <= nearCorner ? up : corner
      }
      data[to + x] = ((packed[from + x] as number) + guess) & 255
    }
  }
  return { width, height, channels, data }
}

function median(values: readonly (readonly [number, number])[]): number {
  const sorted = [...values].sort(([one], [other]) => one - other)
  const half = sorted.reduce((sum, [, weight]) => sum + weight, 0) / 2
  let seen = 0
  for (const [value, weight] of sorted) {
    seen += weight
    if (seen >= half) return value
  }
  return 0
}

function centre(colors: readonly (readonly [Rgb, number])[]): Rgb {
  const channel = (index: 0 | 1 | 2) =>
    median(colors.map(([color, weight]) => [color[index], weight] as const))
  return [channel(0), channel(1), channel(2)]
}

function percentile(values: number[], part: number): number {
  return values[Math.min(values.length - 1, Math.floor(values.length * part))] ?? 0
}

interface Cluster {
  readonly lab: ReturnType<typeof labOf>
  readonly colors: Map<number, number>
}

const unpack = (color: number): Rgb => [(color >> 16) & 255, (color >> 8) & 255, color & 255]
const binOf = (color: number) => (color >> 3) & 0x1f1f1f

export function measureColors(raster: Raster): readonly MeasuredColor[] {
  const { width, height, channels, data } = raster
  const step = Math.max(1, Math.round(Math.max(width, height) / SAMPLED_SIDE))
  const colorAt = (x: number, y: number): number => {
    const at = (y * width + x) * channels
    if (channels === 4 && (data[at + 3] as number) < 250) return -1
    const red = data[at] as number
    return channels === 1
      ? (red << 16) | (red << 8) | red
      : (red << 16) | ((data[at + 1] as number) << 8) | (data[at + 2] as number)
  }
  const change = (one: number, other: number): number =>
    other === -1
      ? 256
      : Math.max(
          Math.abs(((one >> 16) & 255) - ((other >> 16) & 255)),
          Math.abs(((one >> 8) & 255) - ((other >> 8) & 255)),
          Math.abs((one & 255) - (other & 255)),
        )
  const samples: { readonly x: number; readonly y: number; readonly color: number }[] = []
  const bins = new Map<number, Map<number, number>>()
  let total = 0
  for (let y = REACH; y < height - REACH; y += step) {
    for (let x = REACH; x < width - REACH; x += step) {
      const color = colorAt(x, y)
      if (color === -1) continue
      total += 1
      const flat = [
        colorAt(x - REACH, y),
        colorAt(x + REACH, y),
        colorAt(x, y - REACH),
        colorAt(x, y + REACH),
      ].every((other) => change(color, other) <= FLAT_CHANGE)
      if (!flat) continue
      samples.push({ x, y, color })
      const bin = bins.get(binOf(color)) ?? new Map<number, number>()
      bin.set(color, (bin.get(color) ?? 0) + 1)
      bins.set(binOf(color), bin)
    }
  }
  const sizeOf = (colors: Map<number, number>) =>
    [...colors.values()].reduce((sum, count) => sum + count, 0)
  const ranked = [...bins].sort(([, one], [, other]) => sizeOf(other) - sizeOf(one))
  const clusters: Cluster[] = []
  const clusterOf = new Map<number, Cluster>()
  for (const [bin, colors] of ranked.slice(0, MAX_BINS)) {
    const lab = labOf(centre([...colors].map(([color, count]) => [unpack(color), count] as const)))
    let cluster = clusters.find((candidate) => labDistance(candidate.lab, lab) <= SAME_COLOR)
    if (cluster === undefined) {
      cluster = { lab, colors: new Map() }
      clusters.push(cluster)
    }
    clusterOf.set(bin, cluster)
    for (const [color, count] of colors) cluster.colors.set(color, count)
  }
  const places = new Map<Cluster, { readonly xs: number[]; readonly ys: number[] }>()
  for (const { x, y, color } of samples) {
    const cluster = clusterOf.get(binOf(color))
    if (cluster === undefined) continue
    const place = places.get(cluster) ?? { xs: [], ys: [] }
    place.xs.push(x)
    place.ys.push(y)
    places.set(cluster, place)
  }
  const unit = 1080 / width
  return clusters
    .map((cluster) => {
      const count = sizeOf(cluster.colors)
      const colors = [...cluster.colors].map(([color, seen]) => [unpack(color), seen] as const)
      const rgb = centre(colors)
      const exact = colors.reduce(
        (sum, [color, seen]) =>
          color.every((part, index) => Math.abs(part - (rgb[index] as number)) <= SOLID_CHANGE)
            ? sum + seen
            : sum,
        0,
      )
      const { xs = [], ys = [] } = places.get(cluster) ?? {}
      const across = xs.sort((one, other) => one - other)
      const down = ys.sort((one, other) => one - other)
      const left = percentile(across, 0.01)
      const top = percentile(down, 0.01)
      const box = [
        left,
        top,
        percentile(across, 0.99) - left,
        percentile(down, 0.99) - top,
      ] as const
      return {
        hex: hexOf(rgb),
        share: total === 0 ? 0 : count / total,
        flat: exact / count >= MIN_SOLID,
        box: box.map((part) => Math.round(part * unit)) as [number, number, number, number],
      }
    })
    .filter(({ share }) => share >= MIN_SHARE)
    .sort((one, other) => other.share - one.share)
    .slice(0, MAX_COLORS)
}

export function sharedColors(
  measured: ReadonlyMap<string, readonly MeasuredColor[]>,
): readonly SharedColor[] {
  const all = [...measured]
    .flatMap(([image, colors]) =>
      colors.filter(({ flat }) => flat).map((color) => ({ ...color, image })),
    )
    .sort((one, other) => other.share - one.share)
  const groups: (typeof all)[] = []
  for (const color of all) {
    const near = groups
      .map((group) => ({
        group,
        distance: labDistance(labOf(rgbOf(group[0]?.hex ?? color.hex)), labOf(rgbOf(color.hex))),
      }))
      .filter(({ distance }) => distance <= SAME_COLOR)
      .sort((one, other) => one.distance - other.distance)[0]
    if (near === undefined) groups.push([color])
    else near.group.push(color)
  }
  return groups
    .map((group) => ({
      hex: hexOf(centre(group.map(({ hex }) => [rgbOf(hex), 1] as const))),
      images: [...new Set(group.map(({ image }) => image))],
      share: group.reduce((sum, { share }) => sum + share, 0) / Math.max(1, measured.size),
    }))
    .sort((one, other) => other.images.length - one.images.length || other.share - one.share)
}
