import { readFile, writeFile } from "node:fs/promises"
import {
  CREATE_DESIGN_TOOL,
  GENERATE_IMAGE_TOOL,
  IMAGE_SIZES,
  type ImageSize,
  LIST_IMPORTS_TOOL,
  LOTE_LIMITS,
  type Piece,
  type PieceFormat,
  type PieceMediaFile,
  PREPARE_PIECE_TOOL,
  VIEW_IMAGE_TOOL,
  withMediaVersion,
} from "@aivora/contracts"
import { decodePng } from "../brand/measure.ts"
import { sideBySide } from "../brand/side-by-side.ts"
import { REFERENCE_ROLES, type ReferenceRole } from "../images/image-brief.ts"
import type { ImageReference, ImageRequest } from "../images/image-studio.ts"
import { LibraryError } from "../library/library-store.ts"
import { LotesStoreError } from "../lotes/lotes-store.ts"
import skill from "../skills/photo-studio/skill.json" with { type: "json" }
import {
  type AgentTool,
  AgentToolError,
  type AgentToolScope,
  type Fields,
  isFields,
  ToolPreview,
} from "./agent-tool.ts"
import { ownPiece, receipt } from "./lote-tools.ts"

const PROMPT_LENGTH = 8000
const MAX_INPUTS = 5
const MAX_TEXTS = 12
const TEXT_LENGTH = 300
const LISTED_POSTS = 12
const DISCARD_PHOTO_TOOL = "discard_photo"
const PIECE_CHECK = `Before you tell the person it is ready, look at the picture, or open it with ${VIEW_IMAGE_TOOL} if you do not see it. Read every text letter by letter: accents, prices, nothing missing, repeated or added. Compare the logo and the product with the real ones. If something is wrong, call ${GENERATE_IMAGE_TOOL} with this image in fromImageId, its latest revision and a prompt that names only that failure, and add the real product or logo to references if that is what failed. At most two corrections; if it is still wrong, tell the person exactly what.`

const SIZES: Readonly<Record<PieceFormat, readonly ImageSize[]>> = {
  post: ["1080x1080", "1080x1350"],
  carousel: ["1080x1080", "1080x1350"],
  story: ["1080x1920"],
  video: [],
}

export function draftPiece(scope: AgentToolScope, pieceId: unknown, revision: unknown): Piece {
  const piece = ownPiece(scope, pieceId)
  if (piece.status !== "draft") {
    throw new AgentToolError(
      "invalid_transition",
      "Solo se pueden cambiar los archivos de una pieza en borrador.",
      "pieceId",
    )
  }
  if (piece.revision !== revision) {
    throw new AgentToolError(
      "stale_revision",
      "La pieza cambió. Usa read_lotes para ver su revisión actual.",
      "revision",
    )
  }
  return piece
}

export function imageSize({ format }: Piece, size: unknown): ImageSize {
  const allowed = SIZES[format]
  const chosen = allowed.find((candidate) => candidate === size)
  if (chosen === undefined) {
    throw new AgentToolError(
      "malformed_request",
      allowed.length === 0
        ? "Una pieza de vídeo no admite imágenes."
        : `El tamaño para este formato debe ser ${allowed.join(" o ")}.`,
      "size",
    )
  }
  return chosen
}

function anySize(size: unknown): ImageSize {
  const sizes = Object.keys(IMAGE_SIZES) as ImageSize[]
  const chosen = sizes.find((candidate) => candidate === size)
  if (chosen === undefined) {
    throw new AgentToolError(
      "malformed_request",
      `El tamaño debe ser ${sizes.join(" o ")}.`,
      "size",
    )
  }
  return chosen
}

export function slotOf({ format, media }: Piece, imageId: string | undefined): number {
  const index = media.findIndex(({ id, versions = [] }) =>
    [id, ...versions.map((version) => version.id)].includes(imageId ?? ""),
  )
  if (index !== -1 || format === "carousel" || media.length === 0) return index
  return 0
}

export function requireRoom({ media }: Piece, slot: number): void {
  const full =
    slot === -1
      ? media.length >= LOTE_LIMITS.media
      : (media[slot]?.versions?.length ?? 0) >= LOTE_LIMITS.mediaVersions
  if (full) {
    throw new AgentToolError(
      "too_many_images",
      "Esta pieza ya no admite más imágenes ni versiones.",
    )
  }
}

export function attach(scope: AgentToolScope, piece: Piece, slot: number, image: PieceMediaFile) {
  const { network, format, text, hashtags, schedule } = piece
  const media = slot === -1 ? [...piece.media, image] : withMediaVersion(piece.media, slot, image)
  const saved = scope.lotes.apply("agent", {
    kind: "edit",
    pieceId: piece.id,
    revision: piece.revision,
    content: {
      network,
      format,
      text,
      hashtags,
      media,
      ...(schedule === undefined ? {} : { schedule }),
    },
  })
  return saved.pieces.map(receipt)
}

export function attachNew(
  scope: AgentToolScope,
  piece: Piece,
  slot: number,
  image: PieceMediaFile,
) {
  try {
    return { imageId: image.id, pieces: attach(scope, piece, slot, image) }
  } catch (error) {
    if (!(error instanceof LotesStoreError)) throw error
    throw new AgentToolError(
      error.code,
      `La imagen se guardó con el identificador ${image.id}, pero no se añadió a la pieza. ${error.message} Para añadirla sin crear otra, usa use_image.`,
    )
  }
}

export function requireImage(scope: AgentToolScope, id: unknown, field: string): PieceMediaFile {
  const image = scope.images.find(scope.clientId, id)
  if (image === undefined) {
    throw new AgentToolError(
      "unknown_media",
      "Esta imagen no está entre las de este cliente.",
      field,
    )
  }
  return image
}

function requireMaterial(scope: AgentToolScope, id: unknown, field: string): PieceMediaFile {
  const image = requireImage(scope, id, field)
  if (scope.library.recreations(scope.clientId).some(({ file }) => file.id === image.id)) {
    throw new AgentToolError(
      "not_allowed",
      "Esta imagen es una recreación para comprobar la marca. No puede entrar en una pieza.",
      field,
    )
  }
  return image
}

function referenceImages(
  scope: AgentToolScope,
  references: unknown,
  room: number,
): readonly ImageReference[] {
  if (references === undefined) return []
  if (!Array.isArray(references) || references.length > room) {
    throw new AgentToolError(
      "malformed_request",
      `Se admiten hasta ${MAX_INPUTS} imágenes en total, contando la de partida.`,
      "references",
    )
  }
  return references.map((reference: unknown, index) => {
    const { imageId, role }: Fields = isFields(reference) ? reference : {}
    const known = REFERENCE_ROLES.find((candidate) => candidate === role)
    if (known === undefined) {
      throw new AgentToolError(
        "malformed_request",
        `El papel de cada referencia debe ser ${REFERENCE_ROLES.join(", ")}.`,
        `references[${index}].role`,
      )
    }
    return { id: requireMaterial(scope, imageId, `references[${index}].imageId`).id, role: known }
  })
}

function literalTexts(texts: unknown): readonly string[] {
  if (texts === undefined) return []
  const valid =
    Array.isArray(texts) &&
    texts.length <= MAX_TEXTS &&
    texts.every(
      (text) =>
        typeof text === "string" &&
        text.trim() !== "" &&
        text.length <= TEXT_LENGTH &&
        !/[\r\n]|\\n/.test(text),
    )
  if (!valid) {
    throw new AgentToolError(
      "malformed_request",
      `Los textos de la imagen deben ser hasta ${MAX_TEXTS}, de una sola línea y con un máximo de ${TEXT_LENGTH} caracteres cada uno.`,
      "texts",
    )
  }
  return texts
}

function requireBrand(
  { brand, clientId }: AgentToolScope,
  references: readonly ImageReference[],
): void {
  const { items } = brand.sheet(clientId)
  const logos = items.flatMap(({ value }) => (value.kind === "logo" ? [value.imageId] : []))
  const posts = items.flatMap(({ value }) =>
    value.kind === "reference" && value.source === "own" ? [value.imageId] : [],
  )
  const lacks = (role: ReferenceRole, ids: readonly string[]) =>
    ids.length > 0 &&
    !references.some((reference) => reference.role === role && ids.includes(reference.id))
  const missing = [
    ...(lacks("logo", logos) ? [`el logo real con role logo (${logos.join(", ")})`] : []),
    ...(lacks("style", posts)
      ? [
          `una o dos publicaciones del cliente parecidas a este mensaje con role style (${posts.slice(0, LISTED_POSTS).join(", ")})`,
        ]
      : []),
  ]
  if (missing.length === 0) return
  throw new AgentToolError(
    "brand_missing",
    `Este cliente tiene marca. Añade en references ${missing.join(" y ")}. Si la persona pidió otro estilo o no quiere el logo en esta pieza, usa differentOnPurpose.`,
    "references",
  )
}

async function makePhoto(
  scope: AgentToolScope,
  request: ImageRequest,
  name: unknown,
): Promise<ToolPreview> {
  const { clientId, images, library, signal } = scope
  const { from, references } = request
  const known = library.list(clientId)
  const sources = [
    ...new Set([...(from === undefined ? [] : [from]), ...references.map(({ id }) => id)]),
  ].map((id) => ({
    id,
    name: known.find(({ file }) => file.id === id)?.name ?? "una imagen de una pieza",
  }))
  const photo = await images.photo(request, signal)
  const saved = await library.made(
    clientId,
    typeof name === "string" ? name : "Foto creada con IA",
    sources,
    (output) => writeFile(output, photo),
    { madeWithAi: true },
  )
  scope.made.add(saved.file.id)
  const original = from ?? references.find(({ role }) => role === "product")?.id
  const before =
    original === undefined ? undefined : decodePng(await readFile(images.path(clientId, original)))
  const after = decodePng(photo)
  const together = before !== undefined && after !== undefined
  const file = requireImage(scope, saved.file.id, "imageId")
  return new ToolPreview(
    {
      imageId: file.id,
      name: saved.name,
      size: `${file.width}x${file.height}`,
      ...(original === undefined
        ? {}
        : {
            compareWith: original,
            next: `${together ? "The picture shows the original on the left and the new photo on the right. " : ""}Before you use it, check that the product did not change: shape, every word of the label, colours, parts and amount; in a place, count the furniture and the pictures. What the original cut at its edge is invented. For small text, open both with ${VIEW_IMAGE_TOOL}. If it changed, call ${DISCARD_PHOTO_TOOL}. At most two corrections.`,
          }),
    },
    together ? sideBySide(before, after) : await images.preview(clientId, file),
  )
}

async function makePiece(
  scope: AgentToolScope,
  piece: Piece,
  slot: number,
  request: ImageRequest,
): Promise<unknown> {
  const { clientId, images, signal } = scope
  const image = await images.generate(request, signal)
  const preview = await images.preview(clientId, image).catch(() => undefined)
  const result = {
    ...attachNew(scope, piece, slot, image),
    ...(request.texts.length === 0 ? {} : { expectedTexts: request.texts }),
    next: PIECE_CHECK,
  }
  return preview === undefined ? result : new ToolPreview(result, preview)
}

export const IMAGE_TOOLS: readonly AgentTool[] = [
  {
    name: "read_photo_skill",
    description:
      "Read Aivora's short guide to using the client's normal photos in ads, posts and new photos without changing the product. Read it once before the first generate_image of a conversation that starts from a photo of the person.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: () => ({ version: skill.version, guide: skill.document.join("\n") }),
  },
  {
    name: GENERATE_IMAGE_TOOL,
    description: [
      `Create one finished image with GPT Image, through Codex. It is the default way to make every post, carousel page, story and ad: the whole piece comes out in one image, with its photo, brand, composition and texts. Before the first piece of a conversation call ${PREPARE_PIECE_TOOL}, which gives the ids of the logo, the client's own posts and their photos, and read_design_skill; and read_photo_skill if it starts from a photo of the person.`,
      "With pieceId and revision, it adds the image to that draft piece of this conversation; for a carousel, call it once per page, in order. Without pieceId, it saves a photo in the client's library as their material, marked as made with AI: use it when the person wants only the photo, or for a video.",
      "New image: leave out fromImageId and send in references the real product, the real logo and one or two of the client's own posts as style. Edit: send fromImageId, and everything the prompt does not name stays as it was.",
      `If it fails because Codex is missing, off or signed out, or because the plan has no images or no quota left, tell the person the message and that you will make the piece as an HTML design instead, and then use ${CREATE_DESIGN_TOOL}. For any other failure, tell the person the message; do not change the method.`,
      "It takes about a minute and spends the ChatGPT plan of the person, so tell them, make only the images they asked for, and call it one at a time. The image you start from is never changed: in a piece it is kept as a version and use_image can bring it back. Images made with tools from outside Aivora are not saved.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        pieceId: {
          type: "string",
          description:
            "Only to add the image to a draft piece. Leave it out to save it as material.",
        },
        revision: {
          type: "integer",
          description: "Latest revision of the piece. Required with pieceId.",
        },
        prompt: {
          type: "string",
          description:
            "The brief, sent to GPT Image word for word. New image: short labelled lines, in English: Primary request, Scene, Subject, Style, Composition, Lighting, Avoid. Say there how each text looks and where it goes, but write the words themselves only in texts. Edit: only what must change.",
        },
        texts: {
          type: "array",
          items: { type: "string" },
          maxItems: MAX_TEXTS,
          description:
            "Every text the image must show, exactly as it must be read, one line each, the biggest first. In an edit, only the texts that are new or corrected. Only words, prices and dates the person gave or approved. Neutral Spanish with tú, or usted if the brand uses it; vos only if the brand does. The words printed on a product are not texts.",
        },
        size: {
          type: "string",
          enum: Object.keys(IMAGE_SIZES),
          description:
            "Pixels. post and carousel: 1080x1080 or 1080x1350. story: 1080x1920. video pieces take no image. Without pieceId it only decides the shape: 1:1, 4:5 or 9:16.",
        },
        fromImageId: {
          type: "string",
          description: `Image of the same client to edit, as listed in media by read_lotes or by ${LIST_IMPORTS_TOOL}. Only to edit it: it is image 1 and the rest of it stays the same. To use a photo in a new image, put it in references.`,
        },
        references: {
          type: "array",
          items: {
            type: "object",
            properties: {
              imageId: { type: "string" },
              role: { type: "string", enum: REFERENCE_ROLES },
            },
            required: ["imageId", "role"],
            additionalProperties: false,
          },
          maxItems: MAX_INPUTS,
          description: `Images of the same client that GPT Image looks at, up to ${MAX_INPUTS} counting fromImageId. product: the real product, kept exact. logo: the real logo file, kept exact. style: only the look, such as one of the client's posts; its texts, products and people are not copied. other: a place, a person or anything else; say in the prompt what to take from it. They are numbered in this order, after fromImageId: Image 1, Image 2...`,
        },
        differentOnPurpose: {
          type: "boolean",
          description:
            "true only when the person asked for this piece without the client's logo or with a look other than the usual one.",
        },
        name: {
          type: "string",
          description: "Without pieceId: short name for the library, in the person's language.",
        },
      },
      required: ["prompt", "size"],
      additionalProperties: false,
    },
    async run(input, scope) {
      const { pieceId, revision, prompt, size, fromImageId, name } = input
      const piece =
        pieceId === undefined && revision === undefined
          ? undefined
          : draftPiece(scope, pieceId, revision)
      if (typeof prompt !== "string" || prompt.trim() === "" || prompt.length > PROMPT_LENGTH) {
        throw new AgentToolError(
          "malformed_request",
          `La descripción de la imagen debe tener entre 1 y ${PROMPT_LENGTH} caracteres.`,
          "prompt",
        )
      }
      const chosen = piece === undefined ? anySize(size) : imageSize(piece, size)
      const from =
        fromImageId === undefined
          ? undefined
          : requireMaterial(scope, fromImageId, "fromImageId").id
      const references = referenceImages(
        scope,
        input.references,
        from === undefined ? MAX_INPUTS : MAX_INPUTS - 1,
      )
      const request: ImageRequest = {
        clientId: scope.clientId,
        prompt,
        texts: literalTexts(input.texts),
        asset:
          piece === undefined
            ? "one single photo or illustration"
            : `finished ${piece.network} ${piece.format === "carousel" ? "carousel page" : piece.format}, ready to publish`,
        size: chosen,
        from,
        references,
      }
      if (piece === undefined) return makePhoto(scope, request, name)
      const slot = slotOf(piece, from)
      requireRoom(piece, slot)
      const nextPage = piece.format === "carousel" && piece.media.length > 0
      if (from === undefined && !nextPage && input.differentOnPurpose !== true) {
        requireBrand(scope, references)
      }
      return makePiece(scope, piece, slot, request)
    },
  },
  {
    name: DISCARD_PHOTO_TOOL,
    description: `Delete a photo that you made with ${GENERATE_IMAGE_TOOL} in this conversation, because it changed the product or came out wrong. It cannot be undone. It never deletes photos of the person, nor one that is already in a piece.`,
    inputSchema: {
      type: "object",
      properties: { imageId: { type: "string" } },
      required: ["imageId"],
      additionalProperties: false,
    },
    async run({ imageId }, { library, clientId, made }) {
      if (typeof imageId !== "string" || !made.has(imageId)) {
        throw new AgentToolError(
          "not_allowed",
          "Solo puedes borrar las fotos que creaste en esta conversación.",
          "imageId",
        )
      }
      try {
        await library.remove({ clientId, id: imageId, confirmed: false })
      } catch (error) {
        if (!(error instanceof LibraryError) || error.code !== "in_use") throw error
        throw new AgentToolError(
          "in_use",
          "Esta foto ya se usa en una pieza o en la marca, así que no se borró. Quítala de ahí antes o díselo a la persona.",
          "imageId",
        )
      }
      made.delete(imageId)
      return { discarded: imageId }
    },
  },
  {
    name: "use_image",
    description: `Put an image that is already saved for this client in a draft piece, without drawing a new one. Use it for a photo the person added (listed by ${LIST_IMPORTS_TOOL}) or to bring back an earlier version (listed in versions by read_lotes); the image it replaces is kept as a version. If the image does not have a size the format admits, send size: Aivora puts in the piece a copy cut around the centre and keeps the original. When the cut could lose something important, such as a logo or a product near the edge, make the piece from the photo with ${GENERATE_IMAGE_TOOL} instead.`,
    inputSchema: {
      type: "object",
      properties: {
        pieceId: { type: "string" },
        revision: { type: "integer", description: "Latest revision of the piece." },
        imageId: { type: "string" },
        size: {
          type: "string",
          enum: Object.keys(IMAGE_SIZES),
          description:
            "Only to cut an image of another size. post and carousel: 1080x1080 or 1080x1350. story: 1080x1920.",
        },
      },
      required: ["pieceId", "revision", "imageId"],
      additionalProperties: false,
    },
    async run({ pieceId, revision, imageId, size }, scope) {
      const piece = draftPiece(scope, pieceId, revision)
      const image = requireMaterial(scope, imageId, "imageId")
      const own = `${image.width}x${image.height}`
      if (size !== undefined && size !== own) {
        const chosen = imageSize(piece, size)
        const slot = slotOf(piece, image.id)
        requireRoom(piece, slot)
        const { clientId, signal } = scope
        const cut = await scope.images.cut({ clientId, id: image.id, size: chosen }, signal)
        return attachNew(scope, piece, slot, cut)
      }
      if (!SIZES[piece.format].some((allowed) => allowed === own)) {
        throw new AgentToolError(
          "malformed_request",
          `Esta imagen mide ${own} y no sirve tal cual para el formato de la pieza. Envía size para recortarla o crea la pieza a partir de ella con ${GENERATE_IMAGE_TOOL}.`,
          "imageId",
        )
      }
      const slot = slotOf(piece, image.id)
      if (!piece.media[slot]?.versions?.some(({ id }) => id === image.id)) requireRoom(piece, slot)
      return { imageId: image.id, pieces: attach(scope, piece, slot, image) }
    },
  },
]
