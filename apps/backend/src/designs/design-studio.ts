import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { IMAGE_SIZES, mediaPath, type PieceMediaFile } from "@aivora/contracts"
import { AgentToolError } from "../agent-tools/agent-tool.ts"
import type { UsedStyle } from "../brand/brand-style.ts"
import { type ImageStudio, unlessAborted } from "../images/image-studio.ts"
import { pngSize } from "../images/png.ts"
import { REMOVE } from "../managed-install.ts"
import { type Composition, composeImage, type ImageSource } from "../videos/composition.ts"
import type { DesignTools, VideoSuite } from "../videos/video-suite.ts"
import { type ClientFont, type PageFont, pageFonts, type RenderDesign } from "./design-renderer.ts"
import { type DesignSource, readDesignSource, storeDesigned } from "./design-source.ts"

const MIME = "image/png"
const JOBS_DIR = "design-jobs"

export interface DesignRequest extends ImageSource {
  readonly clientId: string
  readonly faithful?: boolean
}

export interface CreatedDesign {
  readonly image: PieceMediaFile
  readonly preview: Buffer
  readonly used?: UsedStyle
}

export interface DesignStudio {
  source(clientId: string, id: string): DesignSource | undefined
  create(request: DesignRequest, signal: AbortSignal): Promise<CreatedDesign>
  close(): Promise<void>
}

export interface DesignStudioOptions {
  readonly dir?: string
  readonly suite: Pick<VideoSuite, "designTools">
  readonly images: Pick<ImageStudio, "find">
  readonly render: RenderDesign
  readonly fonts?: (clientId: string) => readonly ClientFont[]
  readonly palette?: (clientId: string) => readonly string[]
}

export function createDesignStudio({
  dir,
  suite,
  images,
  render,
  fonts = () => [],
  palette = () => [],
}: DesignStudioOptions): DesignStudio {
  const closing = new AbortController()
  let last: Promise<unknown> =
    dir === undefined ? Promise.resolve() : rm(join(dir, JOBS_DIR), REMOVE).catch(() => undefined)

  async function make(
    root: string,
    tools: DesignTools,
    composition: Composition,
    letters: readonly PageFont[],
    { clientId, html, css, size, faithful = false }: DesignRequest,
    signal: AbortSignal,
  ): Promise<CreatedDesign> {
    signal.throwIfAborted()
    const { width, height } = IMAGE_SIZES[size]
    const id = randomUUID()
    const job = join(root, JOBS_DIR, id)
    try {
      mkdirSync(job, { recursive: true })
      const { png, preview, used } = await render(
        {
          job,
          document: composition.document,
          images: new Map(
            composition.images.map((image) => [
              image,
              join(root, mediaPath({ clientId, id: image, mime: MIME })),
            ]),
          ),
          fonts: letters,
          palette: palette(clientId),
          size,
          faithful,
          tools,
        },
        signal,
      )
      const drawn = pngSize(png)
      if (drawn?.width !== width || drawn.height !== height) {
        throw new AgentToolError(
          "invalid_image",
          "La imagen salió incompleta o con otro tamaño, así que no se guardó. Inténtalo de nuevo.",
        )
      }
      signal.throwIfAborted()
      if (!storeDesigned(root, { clientId, id, mime: MIME }, png, { html, css, width, height })) {
        throw new AgentToolError("not_saved", "La imagen no se pudo guardar en el disco.")
      }
      return {
        image: { id, type: "image", mime: MIME, width, height },
        preview,
        ...(used === undefined ? {} : { used }),
      }
    } finally {
      await rm(job, REMOVE).catch(() => {
        process.stderr.write(`aivora-backend: ${job} could not be removed\n`)
      })
    }
  }

  return {
    source: (clientId, id) => (dir === undefined ? undefined : readDesignSource(dir, clientId, id)),
    async create(request, cancelled) {
      if (dir === undefined) {
        throw new AgentToolError(
          "not_saved",
          "Aivora no tiene una carpeta donde guardar la imagen.",
        )
      }
      const tools = suite.designTools()
      const letters = pageFonts(fonts(request.clientId), tools.fonts)
      const composition = composeImage(request, letters.map(({ css }) => css).join(""))
      const missing = composition.images.find(
        (id) => images.find(request.clientId, id) === undefined,
      )
      if (missing !== undefined) {
        throw new AgentToolError(
          "unknown_media",
          `La imagen ${missing} no está entre las de este cliente.`,
          "html",
        )
      }
      const signal = AbortSignal.any([cancelled, closing.signal])
      const work = last.then(() => make(dir, tools, composition, letters, request, signal))
      last = work.catch(() => undefined)
      return unlessAborted(work, signal)
    },
    async close() {
      closing.abort(new AgentToolError("cancelled", "Aivora se está cerrando."))
      await last
    },
  }
}
