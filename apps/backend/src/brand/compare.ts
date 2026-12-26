import { colorDistance, labDistance, labOf, type Rgb, rgbOf } from "./color.ts"
import type { MeasuredColor, Raster } from "./measure.ts"

const SAMPLED_WIDTH = 1080
const NEAR = 0.05
const MIN_SAMPLES = 16
const MAX_LETTER = 330
const LETTER_GAP = 0.9
const SMALL_LETTER_GAP = 1.3
const SAME_ROW = 0.5
const MIN_LETTERS = 3
const MIN_SHAPE = 0.0001
const MIN_GROUND = 0.01
const CELL = 20
const BAND = 0.7
const BAND_GOES_ON = 0.4
const MIN_BAND = 16
const TAKEN = -2
const BUSY_CELL = 0.5
const MIN_PHOTO = 0.03
const SAME_PART = 0.2
const TOLERANCE = 8
const TEXT_END_TOLERANCE = 14
const SMALL_TEXT = 40
const PHOTO_TOLERANCE = 48
const CONSTANT_TOLERANCE = 16
const SAME_PLACE = 160
const EXACT_COLOR = 0.012
const MAX_DIFFERENCES = 12
const MISSING = 300
const USUAL_PART = 0.8
const MIN_REFERENCES = 3

export type Box = readonly [left: number, top: number, right: number, bottom: number]

export interface Part {
  readonly kind: "band" | "shape" | "text" | "photo"
  readonly hex: string
  readonly box: Box
}

export interface Layout {
  readonly height: number
  readonly ground: string
  readonly parts: readonly Part[]
}

interface Blob {
  readonly label: number
  readonly box: Box
  readonly count: number
}

const joined = (one: Box, other: Box): Box => [
  Math.min(one[0], other[0]),
  Math.min(one[1], other[1]),
  Math.max(one[2], other[2]),
  Math.max(one[3], other[3]),
]

const areaOf = ([left, top, right, bottom]: Box): number =>
  Math.max(0, right - left) * Math.max(0, bottom - top)

function shared(one: Box, other: Box): number {
  return areaOf([
    Math.max(one[0], other[0]),
    Math.max(one[1], other[1]),
    Math.min(one[2], other[2]),
    Math.min(one[3], other[3]),
  ])
}

function blobsOf(labels: Int8Array, columns: number, unit: number): readonly Blob[] {
  const rows = labels.length / columns
  const seen = new Uint8Array(labels.length)
  const blobs: Blob[] = []
  for (let start = 0; start < labels.length; start += 1) {
    const label = labels[start] as number
    if (seen[start] === 1 || label < 0) continue
    seen[start] = 1
    const queue = [start]
    let [left, top, right, bottom] = [columns, rows, 0, 0]
    for (let at = 0; at < queue.length; at += 1) {
      const cell = queue[at] as number
      const x = cell % columns
      const y = (cell - x) / columns
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let row = Math.max(0, y - 1); row <= Math.min(rows - 1, y + 1); row += 1) {
        for (let column = Math.max(0, x - 1); column <= Math.min(columns - 1, x + 1); column += 1) {
          const next = row * columns + column
          if (seen[next] === 1 || labels[next] !== label) continue
          seen[next] = 1
          queue.push(next)
        }
      }
    }
    const box: Box = [left * unit, top * unit, (right + 1) * unit, (bottom + 1) * unit]
    blobs.push({ label, box, count: queue.length })
  }
  return blobs
}

function merged(parts: readonly Part[]): readonly Part[] {
  const kept: Part[] = []
  for (const part of parts) {
    const at = kept.findIndex(
      ({ kind, hex, box }) =>
        kind !== "band" &&
        part.kind !== "band" &&
        hex === part.hex &&
        shared(box, part.box) >= Math.min(areaOf(box), areaOf(part.box)) * SAME_PART,
    )
    const known = kept[at]
    if (known === undefined) kept.push(part)
    else
      kept[at] = {
        ...known,
        kind: known.kind === "text" ? part.kind : known.kind,
        box: joined(known.box, part.box),
      }
  }
  return kept
}

const gapOf = (tall: number): number => tall * (tall <= SMALL_TEXT ? SMALL_LETTER_GAP : LETTER_GAP)

function linesOf(letters: readonly Blob[]): readonly { box: Box; count: number; size: number }[] {
  const lines: { box: Box; count: number; size: number; label: number }[] = []
  for (const { label, box, count } of letters.toSorted((one, other) => one.box[0] - other.box[0])) {
    const height = box[3] - box[1]
    const line = lines
      .filter(({ box: near, label: color }) => {
        const tall = near[3] - near[1]
        const over = Math.min(near[3], box[3]) - Math.max(near[1], box[1])
        return (
          color === label &&
          over >= Math.min(tall, height) * SAME_ROW &&
          box[0] - near[2] <= gapOf(Math.max(tall, height))
        )
      })
      .sort((one, other) => other.box[2] - one.box[2])[0]
    if (line === undefined) lines.push({ box, count: 1, size: count, label })
    else {
      line.box = joined(line.box, box)
      line.count += 1
      line.size += count
    }
  }
  return lines
}

function bandsOf(labels: Int8Array, columns: number, ground: number): readonly Blob[] {
  const rows = labels.length / columns
  const bands: Blob[] = []
  let [open, from] = [-1, 0]
  for (let y = 0; y <= rows; y += 1) {
    const counts = new Map<number, number>()
    for (const label of labels.subarray(y * columns, (y + 1) * columns)) {
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    const goesOn = open !== -1 && (counts.get(open) ?? 0) >= columns * BAND_GOES_ON
    const [label = -1] = goesOn
      ? [open]
      : ([...counts].find(
          ([key, count]) => key >= 0 && key !== ground && count >= columns * BAND,
        ) ?? [])
    if (label === open) continue
    if (open !== -1 && y - from >= MIN_BAND) {
      bands.push({ label: open, box: [0, from, columns, y], count: (y - from) * columns })
      for (let at = from * columns; at < y * columns; at += 1) {
        if (labels[at] === open) labels[at] = TAKEN
      }
    }
    open = label
    from = y
  }
  return bands
}

export function layoutOf(raster: Raster, palette: readonly string[]): Layout {
  const { width, height, channels, data } = raster
  const columns = Math.min(SAMPLED_WIDTH, width)
  const step = width / columns
  const rows = Math.floor(height / step)
  const unit = 1080 / columns
  const tones = palette.map((hex) => labOf(rgbOf(hex)))
  const known = new Map<number, number>()
  const labels = new Int8Array(columns * rows)
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const at = (Math.floor((y + 0.5) * step) * width + Math.floor((x + 0.5) * step)) * channels
      const red = data[at] as number
      const color: Rgb =
        channels === 1 ? [red, red, red] : [red, data[at + 1] as number, data[at + 2] as number]
      const key = (color[0] << 16) | (color[1] << 8) | color[2]
      let label = known.get(key)
      if (label === undefined) {
        const lab = labOf(color)
        const [best = 1, index = -1] =
          tones
            .map((tone, position) => [labDistance(tone, lab), position] as const)
            .sort(([one], [other]) => one - other)[0] ?? []
        label = best <= NEAR ? index : -1
        known.set(key, label)
      }
      labels[y * columns + x] = label
    }
  }
  const total = 1080 * rows * unit
  const surface = new Map<number, number>()
  for (const label of labels) if (label >= 0) surface.set(label, (surface.get(label) ?? 0) + 1)
  const [ground = -1] = [...surface].sort(([, one], [, other]) => other - one)[0] ?? []
  const parts: Part[] = bandsOf(labels, columns, ground).map(({ label, box }) => ({
    kind: "band",
    hex: palette[label] as string,
    box: [0, box[1] * unit, 1080, box[3] * unit],
  }))
  const found = blobsOf(labels, columns, unit).filter(({ count }) => count >= MIN_SAMPLES)
  const large = found.filter(({ label, box }) => label !== ground && areaOf(box) > MAX_LETTER ** 2)
  const blobs = found.filter(
    (blob) =>
      !large.some(
        (other) =>
          other !== blob &&
          other.label === blob.label &&
          shared(other.box, blob.box) >= areaOf(blob.box) * 0.99,
      ),
  )

  const wide = Math.ceil(columns / CELL)
  const busy = new Int8Array(wide * Math.ceil(rows / CELL)).fill(-1)
  for (let cell = 0; cell < busy.length; cell += 1) {
    let [loose, all] = [0, 0]
    const [fromX, fromY] = [(cell % wide) * CELL, Math.floor(cell / wide) * CELL]
    for (let y = fromY; y < Math.min(rows, fromY + CELL); y += 1) {
      for (let x = fromX; x < Math.min(columns, fromX + CELL); x += 1) {
        all += 1
        if (labels[y * columns + x] === -1) loose += 1
      }
    }
    if (loose >= all * BUSY_CELL) busy[cell] = 0
  }
  const photos = merged(
    blobsOf(busy, wide, unit * CELL)
      .map(({ box }): Part => ({ kind: "photo", hex: "", box }))
      .filter(({ box }) => areaOf(box) >= total * MIN_PHOTO),
  )

  const inPhoto = (box: Box) =>
    photos.some(
      ({ box: photo }) =>
        shared(photo, box) >= areaOf(box) * 0.9 && areaOf(box) < areaOf(photo) * 0.8,
    )
  const bands = [...parts]
  const isLetter = ({ label, box }: Blob) =>
    box[3] - box[1] <= MAX_LETTER &&
    (label !== ground || bands.some((band) => shared(band.box, box) === areaOf(box)))
  for (const label of surface.keys()) {
    const own = blobs.filter((blob) => blob.label === label)
    const hex = palette[label] as string
    const lines = linesOf(own.filter(isLetter))
    for (const { box, count, size } of lines) {
      const solid = (size * unit * unit) / areaOf(box)
      if (count >= MIN_LETTERS) parts.push({ kind: "text", hex, box })
      else if (areaOf(box) >= total * MIN_SHAPE && (!inPhoto(box) || solid > 0.6)) {
        parts.push({ kind: "shape", hex, box })
      }
    }
    for (const blob of own) {
      if (isLetter(blob)) continue
      const size = blob.count * unit * unit
      const fits = label !== ground || (size >= total * MIN_GROUND && size < total * 0.2)
      if (fits && !inPhoto(blob.box)) {
        parts.push({ kind: "shape", hex, box: blob.box })
      }
    }
  }
  return {
    height: rows * unit,
    ground: palette[ground] ?? "",
    parts: [...photos, ...merged(parts)],
  }
}

const NAMES: Readonly<Record<Part["kind"], string>> = {
  band: "la franja",
  shape: "la forma",
  text: "el texto",
  photo: "la foto",
}

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function named({ kind, hex }: Part): string {
  return hex === "" ? NAMES[kind] : `${NAMES[kind]} ${hex}`
}

function placed({ box }: Part): string {
  const [left, top, right, bottom] = box.map(Math.round) as [number, number, number, number]
  return `x ${left}–${right}, y ${top}–${bottom} (${right - left}×${bottom - top} px)`
}

function atHeight({ height, parts }: Layout, wanted: number): readonly Part[] {
  const shift = wanted - height
  return Math.abs(shift) < 1
    ? parts
    : parts.map((part) => {
        const [left, top, right, bottom] = part.box
        const low = bottom > height * 0.97 || (top + bottom) / 2 > height / 2
        if (!low) return part
        const start = top < height * 0.03 ? top : top + shift
        return { ...part, box: [left, start, right, bottom + shift] as const }
      })
}

function drift(one: Part, other: Part): number {
  return Math.max(...one.box.map((edge, index) => Math.abs(edge - (other.box[index] as number))))
}

function pairsOf(originals: readonly Part[], copies: readonly Part[]): ReadonlyMap<Part, Part> {
  const near = originals
    .flatMap((original) =>
      copies
        .filter(
          ({ kind, hex }) =>
            hex === original.hex && (kind === "photo") === (original.kind === "photo"),
        )
        .map((copy) => ({ original, copy, far: drift(original, copy) })),
    )
    .filter(({ far, original }) => far <= SAME_PLACE || original.kind === "photo")
    .sort((one, other) => one.far - other.far)
  const pairs = new Map<Part, Part>()
  const taken = new Set<Part>()
  for (const { original, copy } of near) {
    if (pairs.has(original) || taken.has(copy)) continue
    pairs.set(original, copy)
    taken.add(copy)
  }
  return pairs
}

export interface Comparison {
  readonly differences: readonly string[]
  readonly distance: number
}

export function compareLayouts(original: Layout, copy: Layout): Comparison {
  const found: { readonly weight: number; readonly text: string }[] = []
  if (original.ground !== copy.ground) {
    found.push({
      weight: MISSING * 2,
      text: `El color que más ocupa es ${original.ground} y en la tuya es ${copy.ground}.`,
    })
  }
  const wanted = atHeight(original, copy.height)
  const pairs = pairsOf(wanted, copy.parts)
  const inside = (part: Part) =>
    copy.parts.some(
      ({ hex, box }) => hex === part.hex && shared(box, part.box) >= areaOf(part.box) * 0.9,
    )
  for (const part of wanted) {
    const mine = pairs.get(part)
    const small = part.kind !== "photo" && part.box[3] - part.box[1] <= SMALL_TEXT
    if ((mine === undefined || small) && inside(part)) continue
    if (mine === undefined) {
      found.push({ weight: MISSING, text: `Falta ${named(part)}: ${placed(part)}.` })
      continue
    }
    const far = drift(part, mine)
    const onlyEnd =
      part.kind === "text" &&
      drift({ ...part, box: [part.box[0], part.box[1], mine.box[2], part.box[3]] }, mine) <=
        TOLERANCE
    const allowed =
      part.kind === "photo" ? PHOTO_TOLERANCE : onlyEnd ? TEXT_END_TOLERANCE : TOLERANCE
    if (far <= allowed) continue
    const [left, top, right, bottom] = part.box
    const tall = bottom - top
    const wide = right - left
    const sameHeight = Math.abs(mine.box[3] - mine.box[1] - tall) <= Math.max(3, tall * 0.04)
    const otherWidth = Math.abs(mine.box[2] - mine.box[0] - wide) > Math.max(TOLERANCE, wide * 0.03)
    found.push({
      weight: far,
      text: `${named(part)}: en la publicación ${placed(part)}; en la tuya ${placed(mine)}.${
        part.kind === "text" && sameHeight && otherWidth
          ? " Misma altura y otro ancho: revisa la letra, el peso o el espaciado."
          : ""
      }`,
    })
  }
  const used = new Set(pairs.values())
  for (const part of copy.parts) {
    if (!used.has(part)) {
      found.push({
        weight: MISSING,
        text: `Sobra ${named(part)}, o en la publicación no se distingue: ${placed(part)}.`,
      })
    }
  }
  found.sort((one, other) => other.weight - one.weight)
  return {
    differences: found.slice(0, MAX_DIFFERENCES).map(({ text }) => sentence(text)),
    distance: found.reduce((sum, { weight }) => sum + weight, 0),
  }
}

export function colorDrift(
  original: readonly MeasuredColor[],
  copy: readonly MeasuredColor[],
): readonly string[] {
  return original.flatMap(({ hex, flat }) => {
    if (!flat) return []
    const [near] = copy
      .filter((color) => color.flat)
      .map((color) => ({ hex: color.hex, distance: colorDistance(color.hex, hex) }))
      .sort((one, other) => one.distance - other.distance)
    return near !== undefined && near.distance > EXACT_COLOR && near.distance <= NEAR
      ? [`Usas ${near.hex} y en la publicación es ${hex}.`]
      : []
  })
}

export function usualParts(layouts: readonly Layout[]): readonly (Part & { seen: number })[] {
  if (layouts.length < MIN_REFERENCES) return []
  const usual: (Part & { seen: number })[] = []
  const same = (one: Part, other: Part) =>
    one.kind === other.kind && one.hex === other.hex && drift(one, other) <= TOLERANCE * 1.5
  for (const { parts } of layouts) {
    for (const part of parts) {
      if (part.kind === "photo" || usual.some((known) => same(known, part))) continue
      const seen = layouts.filter((layout) => layout.parts.some((one) => same(one, part))).length
      if (seen >= layouts.length * USUAL_PART) usual.push({ ...part, seen })
    }
  }
  return usual
}

export function usualNotices(layouts: readonly Layout[], piece: Layout): readonly string[] {
  return usualParts(layouts).flatMap((part) => {
    const sure = `está en ${part.seen} de ${layouts.length} publicaciones del cliente`
    const [left, top, right, bottom] = part.box
    const side = (left + right) / 2 < 540 ? 0 : 2
    const near = piece.parts.filter(({ kind, hex }) => hex === part.hex && kind !== "photo")
    if (near.some(({ box }) => shared(box, part.box) >= areaOf(part.box) * 0.95)) return []
    const mine = near
      .map((one) => ({
        one,
        far: Math.max(
          Math.abs(one.box[side] - part.box[side]),
          Math.abs(one.box[1] - top),
          Math.abs(one.box[3] - bottom),
        ),
      }))
      .sort((one, other) => one.far - other.far)[0]
    if (mine !== undefined && mine.far <= CONSTANT_TOLERANCE) return []
    return [
      mine === undefined || mine.far > SAME_PLACE
        ? `Falta ${named(part)} en ${placed(part)}: ${sure}.`
        : sentence(
            `${named(part)} ${sure} en ${placed(part)}; en esta pieza, ${placed(mine.one)}.`,
          ),
    ]
  })
}
