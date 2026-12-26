import type { ImageFitResult } from "@aivora/contracts"

const MAX_SIDE = 4096

interface Size {
  readonly width: number
  readonly height: number
}

export interface FittableImage {
  isEmpty(): boolean
  getSize(): Size
  crop(area: Size & { readonly x: number; readonly y: number }): FittableImage
  resize(options: Size & { readonly quality: "best" }): FittableImage
  toPNG(): Buffer
}

export function coverArea(from: Size, to: Size): Size & { readonly x: number; readonly y: number } {
  const scale = Math.max(to.width / from.width, to.height / from.height)
  const width = Math.min(from.width, Math.round(to.width / scale))
  const height = Math.min(from.height, Math.round(to.height / scale))
  return {
    x: Math.floor((from.width - width) / 2),
    y: Math.floor((from.height - height) / 2),
    width,
    height,
  }
}

function isSide(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0 && (value as number) <= MAX_SIDE
}

export function answerImageFit(
  message: unknown,
  decode: (data: Buffer) => FittableImage,
): ImageFitResult | undefined {
  if (typeof message !== "object" || message === null) return undefined
  const { type, id, data, width, height } = message as Record<string, unknown>
  if (type !== "image.fit" || typeof id !== "string") return undefined
  const answer = { type: "image.fitted", id } as const
  if (typeof data !== "string" || !isSide(width) || !isSide(height)) return answer
  try {
    const image = decode(Buffer.from(data, "base64"))
    if (image.isEmpty()) return answer
    const size = { width, height }
    const fitted = image
      .crop(coverArea(image.getSize(), size))
      .resize({ ...size, quality: "best" })
      .toPNG()
    return { ...answer, data: fitted.toString("base64") }
  } catch {
    return answer
  }
}
