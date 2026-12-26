import { imageSize } from "@/media/prepare-import"

export const PICTURE_SIDE = 1400
const MAX_PIXELS = 25_000_000
const LIGHT_BYTES = 250 * 1024
const JPEG_QUALITY = 0.85
const WHITE = 0xffffffff

export interface Drawing {
  readonly canvas: OffscreenCanvas
  readonly context: OffscreenCanvasRenderingContext2D
}

export function drawingOf(width: number, height: number): Drawing {
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(width)),
    Math.max(1, Math.round(height)),
  )
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (context === null) throw new Error("there is no canvas")
  context.fillStyle = "#fff"
  context.fillRect(0, 0, canvas.width, canvas.height)
  return { canvas, context }
}

export function isBlank({ canvas, context }: Drawing): boolean {
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  return new Uint32Array(data.buffer).every((pixel) => pixel === WHITE)
}

export async function encodePicture({ canvas }: Drawing): Promise<Blob> {
  const exact = await canvas.convertToBlob({ type: "image/png" })
  if (exact.size <= LIGHT_BYTES) return exact
  const light = await canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY })
  return light.size < exact.size ? light : exact
}

function sizeOf(bytes: Uint8Array<ArrayBuffer>) {
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "GIF8") return imageSize(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
}

export async function redrawPicture(bytes: Uint8Array<ArrayBuffer>): Promise<Blob | undefined> {
  try {
    const size = sizeOf(bytes)
    if (size === undefined || size.width * size.height > MAX_PIXELS) return undefined
    const bitmap = await createImageBitmap(new Blob([bytes]))
    try {
      const scale = Math.min(1, PICTURE_SIDE / Math.max(bitmap.width, bitmap.height))
      const drawing = drawingOf(bitmap.width * scale, bitmap.height * scale)
      const { canvas, context } = drawing
      context.imageSmoothingQuality = "high"
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return await encodePicture(drawing)
    } finally {
      bitmap.close()
    }
  } catch {
    return undefined
  }
}
