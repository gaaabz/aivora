import {
  audioFormat,
  FILE_HEAD_BYTES,
  isHeic,
  isMov,
  LIBRARY_LIMITS,
  type LibraryRefusalCode,
} from "@aivora/contracts"

export type PreparedImport =
  | { readonly ok: true; readonly body: Blob }
  | { readonly ok: false; readonly code: LibraryRefusalCode; readonly message: string }

export interface PrepareOptions {
  readonly convertPhoto: (photo: Blob) => Promise<PreparedImport>
  readonly type?: "image/png" | "image/jpeg"
}

interface PixelSize {
  readonly width: number
  readonly height: number
}

const MEGABYTE = 1024 * 1024
const JPEG_QUALITY = 0.9
const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n"
const JPEG_SIGNATURE = "\xff\xd8\xff"
const PHONE_PHOTOS = ["mif1", "msf1", "hevc", "avif", "avis"]
const DAMAGED = "La imagen está dañada o incompleta."

function refuse(message: string): PreparedImport {
  return { ok: false, code: "invalid_file", message }
}

function textOf(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end))
}

function viewOf({ buffer, byteOffset, byteLength }: Uint8Array): DataView {
  return new DataView(buffer, byteOffset, byteLength)
}

function jpegSize(bytes: Uint8Array): PixelSize | undefined {
  const view = viewOf(bytes)
  let at = 2
  while (view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1)
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
    }
    if (marker === 0xd9 || marker === 0xda) return undefined
    at += 2 + view.getUint16(at + 2)
  }
  return undefined
}

function webpSize(bytes: Uint8Array): PixelSize | undefined {
  const view = viewOf(bytes)
  switch (textOf(bytes, 12, 16)) {
    case "VP8X":
      return {
        width: 1 + (view.getUint32(24, true) & 0xffffff),
        height: 1 + (view.getUint32(26, true) >>> 8),
      }
    case "VP8L": {
      const bits = view.getUint32(21, true)
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
    }
    case "VP8 ":
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      }
    default:
      return undefined
  }
}

export function imageSize(bytes: Uint8Array): PixelSize | undefined {
  try {
    if (textOf(bytes, 0, 8) === PNG_SIGNATURE) {
      const view = viewOf(bytes)
      return { width: view.getUint32(16), height: view.getUint32(20) }
    }
    return textOf(bytes, 0, 3) === JPEG_SIGNATURE ? jpegSize(bytes) : webpSize(bytes)
  } catch {
    return undefined
  }
}

export function kindOf(
  head: Uint8Array,
): "image" | "heic" | "video" | "audio" | { readonly refusal: string } {
  if (textOf(head, 0, 8) === PNG_SIGNATURE || textOf(head, 0, 3) === JPEG_SIGNATURE) return "image"
  if (textOf(head, 0, 4) === "RIFF" && textOf(head, 8, 12) === "WEBP") return "image"
  if (audioFormat(head) !== undefined) return "audio"
  if (isMov(head)) return "video"
  if (textOf(head, 4, 8) === "ftyp") {
    if (isHeic(head)) return "heic"
    return PHONE_PHOTOS.includes(textOf(head, 8, 12))
      ? { refusal: "Las fotos AVIF y las ráfagas no se admiten. Guárdala como JPEG o PNG." }
      : "video"
  }
  return {
    refusal:
      "No es una foto PNG, JPEG, WebP o HEIC, un vídeo MP4 o MOV ni un audio MP3, M4A o WAV.",
  }
}

async function redraw(file: Blob, type: string): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, LIBRARY_LIMITS.storedSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext("2d")
    if (context === null) throw new Error("there is no canvas")
    context.imageSmoothingQuality = "high"
    context.drawImage(bitmap, 0, 0, width, height)
    return await canvas.convertToBlob({ type, quality: JPEG_QUALITY })
  } finally {
    bitmap.close()
  }
}

export async function prepareImport(
  file: Blob,
  { convertPhoto, type = "image/png" }: PrepareOptions,
): Promise<PreparedImport> {
  let picture = file
  const { imageBytes, videoBytes, audioBytes, imagePixels, imageSide } = LIBRARY_LIMITS
  try {
    const kind = kindOf(new Uint8Array(await file.slice(0, FILE_HEAD_BYTES).arrayBuffer()))
    if (typeof kind === "object") return refuse(kind.refusal)
    const [most, what] =
      kind === "video"
        ? [videoBytes, "un vídeo"]
        : kind === "audio"
          ? [audioBytes, "un audio"]
          : [imageBytes, "una imagen"]
    if (file.size > most) {
      return refuse(
        `Pesa ${Math.ceil(file.size / MEGABYTE)} MB y el máximo para ${what} es ${most / MEGABYTE} MB.`,
      )
    }
    if (kind === "video" || kind === "audio") return { ok: true, body: file }
    if (kind === "heic") {
      const converted = await convertPhoto(file)
      if (!converted.ok) return converted
      picture = converted.body
    }
    const size = imageSize(new Uint8Array(await picture.arrayBuffer()))
    if (size === undefined || size.width === 0 || size.height === 0) return refuse(DAMAGED)
    const { width, height } = size
    if (width * height > imagePixels || Math.max(width, height) > imageSide) {
      return refuse(
        `Mide ${width} × ${height} píxeles y el máximo es ${imagePixels / 1_000_000} megapíxeles y ${imageSide} píxeles por lado.`,
      )
    }
  } catch {
    return refuse("No se pudo leer el archivo.")
  }
  try {
    return { ok: true, body: await redraw(picture, type) }
  } catch {
    return refuse(DAMAGED)
  }
}
