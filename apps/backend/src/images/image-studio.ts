import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  IMAGE_SIZES,
  type ImageSize,
  isMediaId,
  mediaPath,
  type PieceMediaFile,
} from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import { writeStored } from "../stored-file.ts"
import type { DrawImage } from "./codex-image.ts"
import { type ImageBrief, imageBrief, type ReferenceRole } from "./image-brief.ts"
import type { FitImage } from "./image-fitter.ts"
import { pngSize } from "./png.ts"

const MIME = "image/png"
const MAX_RATIO_DRIFT = 0.1
const PREVIEW_SIDE = 1024

export interface ImageReference {
  readonly id: string
  readonly role: ReferenceRole
}

export interface ImageRequest extends Pick<ImageBrief, "prompt" | "asset" | "texts"> {
  readonly clientId: string
  readonly size: ImageSize
  readonly from?: string | undefined
  readonly references: readonly ImageReference[]
}

export interface ImageCut {
  readonly clientId: string
  readonly id: string
  readonly size: ImageSize
}

export interface ImageStudio {
  find(clientId: string, id: unknown): PieceMediaFile | undefined
  path(clientId: string, id: string): string
  generate(request: ImageRequest, signal: AbortSignal): Promise<PieceMediaFile>
  photo(request: ImageRequest, signal: AbortSignal): Promise<Buffer>
  cut(request: ImageCut, signal: AbortSignal): Promise<PieceMediaFile>
  preview(clientId: string, image: PieceMediaFile): Promise<Buffer>
}

export interface ImageStudioOptions {
  readonly dir?: string
  readonly draw: DrawImage
  readonly fit: FitImage
}

function invalidImage(): AgentToolError {
  return new AgentToolError(
    "invalid_image",
    "La imagen no se pudo preparar: el archivo no es válido. Inténtalo de nuevo.",
  )
}

export function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    signal.addEventListener("abort", abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

export function createImageStudio({ dir, draw, fit }: ImageStudioOptions): ImageStudio {
  let last: Promise<unknown> = Promise.resolve()

  function fileOf(root: string, clientId: string, id: string): string {
    return join(root, mediaPath({ clientId, id, mime: MIME }))
  }

  async function store(
    root: string,
    { clientId, id, size }: ImageCut,
    original: Buffer,
    signal: AbortSignal,
  ): Promise<PieceMediaFile> {
    const { width, height } = IMAGE_SIZES[size]
    const file = fileOf(root, clientId, id)
    const fitted = await fit(original, { width, height })
    signal.throwIfAborted()
    const final = fitted === undefined ? undefined : pngSize(fitted)
    if (fitted === undefined || final?.width !== width || final.height !== height) {
      throw invalidImage()
    }
    if (!writeStored(file, fitted)) {
      rmSync(`${file}.tmp`, { force: true })
      throw new AgentToolError("not_saved", "La imagen no se pudo guardar en el disco.")
    }
    return { id, type: "image", mime: MIME, width, height }
  }

  function drawFor(
    root: string,
    { clientId, size, from, references, ...request }: ImageRequest,
    signal: AbortSignal,
  ): Promise<Buffer> {
    signal.throwIfAborted()
    const cwd = join(root, "media", clientId)
    mkdirSync(cwd, { recursive: true })
    const brief = imageBrief({
      ...request,
      ratio: IMAGE_SIZES[size].ratio,
      edits: from !== undefined,
      roles: references.map(({ role }) => role),
    })
    const ids = [...(from === undefined ? [] : [from]), ...references.map(({ id }) => id)]
    return draw({ brief, cwd, references: ids.map((id) => fileOf(root, clientId, id)) }, signal)
  }

  async function create(
    root: string,
    request: ImageRequest,
    signal: AbortSignal,
  ): Promise<PieceMediaFile> {
    const { clientId, size } = request
    const { width, height } = IMAGE_SIZES[size]
    const original = await drawFor(root, request, signal)
    const drawn = pngSize(original)
    if (drawn === undefined) throw invalidImage()
    if (Math.abs((drawn.width / drawn.height) * (height / width) - 1) > MAX_RATIO_DRIFT) {
      throw new AgentToolError(
        "wrong_ratio",
        `Codex creó una imagen de ${drawn.width}x${drawn.height}, que no sirve para ${size} sin recortarla. Inténtalo de nuevo.`,
      )
    }
    return store(root, { clientId, id: randomUUID(), size }, original, signal)
  }

  function queued<T>(work: (root: string) => Promise<T>, signal: AbortSignal): Promise<T> {
    if (dir === undefined) {
      return Promise.reject(
        new AgentToolError("not_saved", "Aivora no tiene una carpeta donde guardar la imagen."),
      )
    }
    const next = last.then(() => work(dir))
    last = next.catch(() => undefined)
    return unlessAborted(next, signal)
  }

  return {
    path(clientId, id) {
      if (dir === undefined) throw invalidImage()
      return fileOf(dir, clientId, id)
    },
    find(clientId, id) {
      if (dir === undefined || !isMediaId(id)) return undefined
      try {
        const size = pngSize(readFileSync(fileOf(dir, clientId, id)))
        return size === undefined ? undefined : { id, type: "image", mime: MIME, ...size }
      } catch {
        return undefined
      }
    },
    async preview(clientId, { id, width, height }) {
      if (dir === undefined) throw invalidImage()
      const original = await readFile(fileOf(dir, clientId, id))
      const scale = PREVIEW_SIDE / Math.max(width, height)
      if (scale >= 1) return original
      const reduced = await fit(original, {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
      })
      if (reduced === undefined) throw invalidImage()
      return reduced
    },
    async cut({ clientId, id, size }, signal) {
      if (dir === undefined) {
        throw new AgentToolError(
          "not_saved",
          "Aivora no tiene una carpeta donde guardar la imagen.",
        )
      }
      const original = await readFile(fileOf(dir, clientId, id))
      return store(dir, { clientId, id: randomUUID(), size }, original, signal)
    },
    generate: (request, signal) => queued((root) => create(root, request, signal), signal),
    photo: (request, signal) => queued((root) => drawFor(root, request, signal), signal),
  }
}
