import { readFileSync } from "node:fs"
import {
  type BrandReference,
  type BrandSheet,
  IMAGE_SIZES,
  type ImageSize,
  mediaName,
  READ_BRAND_TOOL,
  VIEW_IMAGE_TOOL,
} from "@aivora/contracts"
import { brandNotices, brandPalette } from "../brand/brand-style.ts"
import { colorDistance, SAME_COLOR } from "../brand/color.ts"
import {
  colorDrift,
  compareLayouts,
  type Layout,
  layoutOf,
  usualNotices,
} from "../brand/compare.ts"
import { decodePng, measureColors, type Raster } from "../brand/measure.ts"
import { samePicture, sideBySide, type Thumb, thumbOf } from "../brand/side-by-side.ts"
import { composeImage } from "../videos/composition.ts"
import { AgentToolError, type AgentToolScope, type Fields, ToolPreview } from "./agent-tool.ts"

export const MAX_ATTEMPTS = 3
const RATIO_DRIFT = 0.08
const COMPARED_REFERENCES = 12
const MIN_NEW_SHARE = 0.15
const MIN_SOLID = 0.6
const CORRECTABLE: ReadonlySet<string> = new Set([
  "check_failed",
  "malformed_request",
  "original_inside",
])

const layouts = new WeakMap<object, Map<string, Layout>>()

export interface RecreationTries {
  readonly attempts: number
  readonly best: { readonly id: string; readonly distance: number }
  readonly pending: boolean
}

export interface DesignInput {
  readonly size: unknown
  readonly html: string
  readonly css: string
}

function roundOf({ runId }: AgentToolScope, id: unknown): string {
  return `${runId ?? ""}/${id}`
}

function otherWork(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function rasterOf({ images, clientId }: AgentToolScope, id: string): Raster | undefined {
  try {
    return decodePng(readFileSync(images.path(clientId, id)))
  } catch {
    return undefined
  }
}

function references({ items, proposals }: BrandSheet): readonly BrandReference[] {
  return [...items, ...proposals.flatMap(({ draft }) => draft ?? [])].flatMap(({ value }) =>
    value.kind === "reference" ? [value] : [],
  )
}

function ratioDrift({ width, height }: { width: number; height: number }, size: ImageSize): number {
  const wanted = IMAGE_SIZES[size]
  return Math.abs((width / height) * (wanted.height / wanted.width) - 1)
}

function postOf({ brand, clientId, seen }: AgentToolScope, id: unknown): BrandReference {
  const post = brand
    .sheet(clientId)
    .items.flatMap(({ value }) => (value.kind === "reference" ? [value] : []))
    .find(({ imageId }) => imageId === id)
  if (post?.source !== "own") {
    throw new AgentToolError(
      "unknown_media",
      post === undefined
        ? `Esta imagen no es una publicación confirmada en la ficha. Usa el id de una referencia own de ${READ_BRAND_TOOL}.`
        : "Esta referencia es solo inspiración. Compara con una publicación propia del cliente (own).",
      "recreates",
    )
  }
  if (!seen.has(post.imageId)) {
    throw new AgentToolError(
      "look_first",
      `Mira antes esta publicación con ${VIEW_IMAGE_TOOL}.`,
      "recreates",
    )
  }
  return post
}

function sizeFor(original: Raster, size: unknown): ImageSize {
  const sizes = (Object.keys(IMAGE_SIZES) as ImageSize[]).sort(
    (one, other) => ratioDrift(original, one) - ratioDrift(original, other),
  )
  const [best] = sizes
  if (best === undefined || ratioDrift(original, best) > RATIO_DRIFT) {
    throw new AgentToolError(
      "not_comparable",
      `Esta imagen mide ${original.width}x${original.height}: parece una captura de pantalla completa o está cortada, así que no se puede comparar. Elige otra publicación del cliente o díselo a la persona.`,
      "recreates",
    )
  }
  if (size !== best) {
    throw new AgentToolError("malformed_request", `Para esta publicación usa size ${best}.`, "size")
  }
  return best
}

async function materialsCopying(
  scope: AgentToolScope,
  sheet: BrandSheet,
  used: readonly string[],
): Promise<string | undefined> {
  const { library, clientId, signal } = scope
  const posts = new Set(references(sheet).map(({ imageId }) => imageId))
  const allowed = new Set([
    ...sheet.items.flatMap(({ value }) => (value.kind === "logo" ? [value.imageId] : [])),
    ...library.list(clientId).map(({ file }) => file.id),
  ])
  const ids = [...new Set(used)]
  const forbidden = ids.find((id) => posts.has(id) || !allowed.has(id))
  if (forbidden !== undefined || ids.length === 0) return forbidden
  const thumb = async (id: string) => {
    await otherWork()
    signal.throwIfAborted()
    const raster = rasterOf(scope, id)
    return raster === undefined ? undefined : thumbOf(raster)
  }
  const pictures: { readonly id: string; readonly small: Thumb }[] = []
  for (const id of ids) {
    const small = await thumb(id)
    if (small !== undefined) pictures.push({ id, small })
  }
  for (const post of posts) {
    const original = await thumb(post)
    const copy = pictures.find(
      ({ small }) => original !== undefined && samePicture(original, small),
    )
    if (copy !== undefined) return copy.id
  }
  return undefined
}

async function requireMaterials(
  scope: AgentToolScope,
  sheet: BrandSheet,
  used: readonly string[],
): Promise<void> {
  const wrong = await materialsCopying(scope, sheet, used)
  if (wrong === undefined) return
  throw new AgentToolError(
    "original_inside",
    `La imagen ${wrong} no vale aquí. Una recreación se hace de nuevo con la ficha, los logos y las fotos que añadió la persona, nunca con una publicación ni con una parte de ella. Si no tienes la foto original, usa otra foto suya parecida y dilo.`,
    "html",
  )
}

export async function recreate(
  scope: AgentToolScope,
  recreates: unknown,
  design: DesignInput,
): Promise<ToolPreview> {
  try {
    return await attempt(scope, recreates, design)
  } catch (error) {
    const round = roundOf(scope, recreates)
    const tries = scope.recreations.get(round)
    const correctable = error instanceof AgentToolError && CORRECTABLE.has(error.code)
    if (tries !== undefined && !correctable) {
      scope.recreations.set(round, { ...tries, pending: false })
    }
    throw error
  }
}

async function attempt(
  scope: AgentToolScope,
  recreates: unknown,
  { size, html, css }: DesignInput,
): Promise<ToolPreview> {
  const { brand, clientId, designs, library, recreations, signal } = scope
  const post = postOf(scope, recreates)
  if (html.trim() === "" || css.trim() === "") {
    throw new AgentToolError(
      "malformed_request",
      "La publicación sirve, pero Aivora no la copia por ti. Escribe tú el html y el css completos que la rehacen, con sus textos y las medidas de la ficha, y vuelve a llamar.",
      "html",
    )
  }
  const sheet = brand.sheet(clientId)
  const original = rasterOf(scope, post.imageId)
  if (original === undefined) {
    throw new AgentToolError(
      "invalid_image",
      "La publicación no se puede medir. Elige otra.",
      "recreates",
    )
  }
  const chosen = sizeFor(original, size)
  const round = roundOf(scope, post.imageId)
  const tries = recreations.get(round)
  if (tries !== undefined && tries.attempts >= MAX_ATTEMPTS) {
    throw new AgentToolError(
      "no_attempts_left",
      `Ya hiciste ${MAX_ATTEMPTS} intentos con esta publicación. Aivora guarda el mejor: enséñalo y di con palabras simples qué no coincide.`,
      "recreates",
    )
  }
  const request = { clientId, size: chosen, html, css, faithful: true }
  await requireMaterials(scope, sheet, composeImage(request, "").images)
  const { image, used } = await designs.create(request, signal)
  const copy = rasterOf(scope, image.id)
  if (copy === undefined)
    throw new AgentToolError("invalid_image", "La recreación no se pudo medir.")

  const [there, here] = [measureColors(original), measureColors(copy)]
  const palette = [...brandPalette(sheet.items)]
  const drawn = there.filter(({ hex, share, flat, box }) => {
    if (!flat) return false
    if (palette.some((known) => colorDistance(known, hex) <= SAME_COLOR)) return true
    const surface = (1080 * 1080 * original.height) / original.width
    const solid = share >= MIN_NEW_SHARE && share * surface >= box[2] * box[3] * MIN_SOLID
    if (solid) palette.push(hex)
    return solid
  })
  const { differences, distance } = compareLayouts(
    layoutOf(original, palette),
    layoutOf(copy, palette),
  )
  const attempts = (tries?.attempts ?? 0) + 1
  const better = tries === undefined || distance <= tries.best.distance
  const best = better ? { id: image.id, distance } : tries.best
  library.keepRecreation({
    clientId,
    name: mediaName(`Recreación: ${post.text.split("\n")[0] || "publicación sin texto"}`),
    file: image,
    recreates: post.imageId,
  })
  const loser = better ? tries?.best.id : image.id
  if (loser !== undefined) await library.remove({ clientId, id: loser, confirmed: true })
  const found = [
    ...colorDrift(drawn, here),
    ...(used === undefined ? [] : brandNotices(used, sheet.items)),
    ...differences,
  ]
  const left = MAX_ATTEMPTS - attempts
  recreations.set(round, { attempts, best, pending: left > 0 && found.length > 0 })
  return new ToolPreview(
    {
      recreationId: best.id,
      recreates: post.imageId,
      attemptsLeft: left,
      differences: found,
      ...(better ? {} : { kept: "Aivora conserva el intento anterior: se parecía más que este." }),
      next: [
        "The picture shows the client's post on the left and yours on the right. Compare them yourself too: the measures do not see the shape of letters, the crop of a photo or the finish.",
        left === 0
          ? "No attempts left: show it and say in simple words what does not match."
          : found.length === 0
            ? "If you see nothing else to fix, go on."
            : "Fix what is yours to fix and call again with the whole design. Leave out what depends on a photo or a font you do not have, and tell the person.",
      ].join(" "),
    },
    sideBySide(original, copy),
  )
}

export function requireCorrected(
  recreations: AgentToolScope["recreations"],
  runId: string | undefined,
): void {
  const pending = [...recreations].flatMap(([round, tries]) =>
    tries.pending && round.startsWith(`${runId ?? ""}/`) ? [round.split("/").at(-1)] : [],
  )
  if (pending.length === 0) return
  throw new AgentToolError(
    "correct_first",
    `Antes de preguntar o proponer, usa los intentos que quedan: mira la publicación y tu recreación juntas, corrige lo que dice differences y vuelve a llamar a create_design con recreates para ${pending.join(", ")}.`,
  )
}

export async function placementNotices(
  scope: AgentToolScope,
  pieceImageId: string,
): Promise<readonly string[]> {
  const { brand, clientId, signal } = scope
  const { items } = brand.sheet(clientId)
  const piece = rasterOf(scope, pieceImageId)
  const palette = brandPalette(items)
  if (piece === undefined || palette.length === 0) return []
  const known = layouts.get(brand) ?? new Map<string, Layout>()
  layouts.set(brand, known)
  const usual: Layout[] = []
  const posts = items.flatMap(({ value }) =>
    value.kind === "reference" && value.source === "own" ? [value.imageId] : [],
  )
  for (const id of posts.slice(-COMPARED_REFERENCES)) {
    signal.throwIfAborted()
    const key = `${clientId}/${id}/${palette.join()}`
    let layout = known.get(key)
    if (layout === undefined) {
      const raster = rasterOf(scope, id)
      if (raster === undefined) continue
      layout = layoutOf(raster, palette)
      known.set(key, layout)
      await otherWork()
    }
    usual.push(layout)
  }
  const mine = layoutOf(piece, palette)
  return usualNotices(
    usual.filter(({ height }) => Math.abs(height / mine.height - 1) <= RATIO_DRIFT),
    mine,
  )
}

export function latestRecreations({
  brand,
  library,
  clientId,
}: Pick<AgentToolScope, "brand" | "library" | "clientId">): readonly Fields[] {
  const posts = new Set(
    brand
      .sheet(clientId)
      .items.flatMap(({ value }) =>
        value.kind === "reference" && value.source === "own" ? [value.imageId] : [],
      ),
  )
  const latest = new Map(
    library
      .recreations(clientId)
      .flatMap(({ file, recreates }) =>
        recreates !== undefined && posts.has(recreates) ? [[recreates, file.id] as const] : [],
      ),
  )
  return [...latest].map(([recreates, designId]) => ({ recreates, designId }))
}
