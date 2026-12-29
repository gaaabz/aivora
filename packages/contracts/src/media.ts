import { isClientId } from "./client.ts"
import { isMediaId, MEDIA_FILES } from "./lote.ts"

export const GENERATE_IMAGE_TOOL = "generate_image"
export const CREATE_DESIGN_TOOL = "create_design"

const STORED_FILES = { ...MEDIA_FILES, "audio/mp4": { extension: "m4a" } } as const

export type StoredMime = keyof typeof STORED_FILES

export const IMAGE_SIZES = {
  "1080x1080": { width: 1080, height: 1080, ratio: "1:1" },
  "1080x1350": { width: 1080, height: 1350, ratio: "4:5" },
  "1080x1920": { width: 1080, height: 1920, ratio: "9:16" },
} as const

export type ImageSize = keyof typeof IMAGE_SIZES

export interface MediaTarget {
  readonly clientId: string
  readonly id: string
  readonly mime: StoredMime
}

export type MediaOutcome =
  | { readonly ok: true; readonly mime: StoredMime; readonly data: Uint8Array<ArrayBuffer> }
  | {
      readonly ok: false
      readonly refusal: {
        readonly code: "malformed_request" | "unknown_media"
        readonly message: string
      }
    }

export interface MediaBridge {
  readMedia(target: MediaTarget): Promise<MediaOutcome>
  mediaUrl?(target: MediaTarget): Promise<string>
}

export interface ImageFitCall {
  readonly type: "image.fit"
  readonly id: string
  readonly data: string
  readonly width: number
  readonly height: number
}

export interface ImageFitResult {
  readonly type: "image.fitted"
  readonly id: string
  readonly data?: string
}

export function mediaPath({ clientId, id, mime }: MediaTarget): string {
  return `media/${clientId}/${id}.${STORED_FILES[mime].extension}`
}

export function parseMediaTarget(input: unknown): MediaTarget | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { clientId, id, mime } = input as Record<string, unknown>
  if (!isClientId(clientId) || !isMediaId(id)) return undefined
  if (typeof mime !== "string" || !Object.hasOwn(STORED_FILES, mime)) return undefined
  return { clientId, id, mime: mime as StoredMime }
}
