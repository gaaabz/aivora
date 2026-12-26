import type { IncomingMessage } from "node:http"
import { Readable } from "node:stream"
import {
  BRAND_LIMITS,
  type BrandRefusalCode,
  type BrandSheet,
  isClientId,
  type PieceNetwork,
  parseBrandCommand,
  parseBrandPost,
} from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import { cleanPng } from "../images/png.ts"
import { LibraryError, type LibraryStore } from "../library/library-store.ts"
import { BrandError, type BrandStore } from "./brand-store.ts"

export const MAX_BRAND_REQUEST_BYTES = 32 * 1024
export const MAX_BRAND_POST_BYTES = 32 * 1024 * 1024

const NETWORK_NAMES: Readonly<Record<PieceNetwork, string>> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
}

export interface BrandSurface {
  readonly store: BrandStore
  readonly bundledFont: (file: string) => Buffer | undefined
}

const STATUS_OF: Partial<Record<BrandRefusalCode, number>> = {
  malformed_request: 400,
  unknown_client: 404,
  unknown_item: 404,
  unknown_media: 404,
  stale_revision: 409,
  too_many: 409,
  too_large: 413,
  invalid_font: 422,
}

async function answerWith(body: () => unknown): Promise<RouteAnswer> {
  try {
    return { status: 200, body: JSON.stringify(await body()) }
  } catch (error) {
    const { code, message } =
      error instanceof BrandError
        ? error
        : new BrandError(
            "brand_failed",
            error instanceof LibraryError ? error.message : "La marca no se pudo leer.",
          )
    return { status: STATUS_OF[code] ?? 500, body: JSON.stringify({ error: code, message }) }
  }
}

function answer(sheet: () => BrandSheet | Promise<BrandSheet>): Promise<RouteAnswer> {
  return answerWith(async () => ({ sheet: await sheet() }))
}

function bodyOf(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody)
  } catch {
    return undefined
  }
}

function clientOf(query: URLSearchParams): string {
  const clientId = query.get("client")
  if (!isClientId(clientId)) throw new BrandError("malformed_request", "Falta el cliente.")
  return clientId
}

export function answerBrand({ store }: BrandSurface, query: URLSearchParams): Promise<RouteAnswer> {
  return answer(() => store.sheet(clientOf(query)))
}

export function answerBrandCommand({ store }: BrandSurface, rawBody: string): Promise<RouteAnswer> {
  return answer(() => {
    const command = parseBrandCommand(bodyOf(rawBody))
    if (!command.ok) throw new BrandError("malformed_request", command.error)
    return store.apply(command.value)
  })
}

export async function saveBrandPost(
  store: BrandStore,
  library: Pick<LibraryStore, "add" | "remove">,
  input: unknown,
) {
  const post = parseBrandPost(input)
  if (!post.ok) throw new BrandError("malformed_request", post.error)
  const { clientId, value } = post.value
  const image = cleanPng(Buffer.from(post.value.image, "base64"))
  if (image === undefined) throw new BrandError("malformed_request", "La imagen está dañada.")
  const known = store.completePost(post.value, image)
  if (known !== undefined) return { clientId, outcome: known }
  const name = `Publicación de ${NETWORK_NAMES[value.network]}`
  const { file } = await library.add(clientId, name, Readable.from([image]))
  const discard = (): Promise<void> => library.remove({ clientId, id: file.id, confirmed: true })
  try {
    const outcome = store.addPost(post.value, image, file.id)
    if (outcome !== "saved") await discard()
    return { clientId, outcome }
  } catch (error) {
    await discard()
    throw error
  }
}

export function answerBrandPost(
  { store }: BrandSurface,
  library: Pick<LibraryStore, "add" | "remove">,
  rawBody: string,
): Promise<RouteAnswer> {
  return answerWith(async () => {
    const { clientId, outcome } = await saveBrandPost(store, library, bodyOf(rawBody))
    return { sheet: store.sheet(clientId), outcome }
  })
}

export function answerFontUpload(
  { store }: BrandSurface,
  query: URLSearchParams,
  request: IncomingMessage,
): Promise<RouteAnswer> {
  return answer(async () => {
    const clientId = clientOf(query)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > BRAND_LIMITS.fontBytes) {
        throw new BrandError(
          "too_large",
          `La letra supera el máximo de ${BRAND_LIMITS.fontBytes / 1024 / 1024} MB.`,
        )
      }
      chunks.push(chunk)
    }
    return store.addFont(clientId, query.get("name") ?? "", Buffer.concat(chunks))
  })
}

export function readBrandFont(
  { store, bundledFont }: BrandSurface,
  query: URLSearchParams,
): Buffer | undefined {
  const id = query.get("id") ?? ""
  return store.readFont(query.get("client") ?? "", id) ?? bundledFont(id)
}
