import { LIBRARY_LIMITS } from "@aivora/contracts"
import { describe, expect, it, vi } from "vitest"

import { readAnswer } from "../src/media/library-api"
import { imageSize, kindOf, prepareImport } from "../src/media/prepare-import"

const bytes = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0))
const convertPhoto = async () => ({
  ok: false as const,
  code: "converter_missing" as const,
  message: "Falta FFmpeg.",
})
const PNG = bytes("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x04\0\0\0\x02\0")
const JPEG = bytes("\xff\xd8\xff\xe1\0\x06EXIF\xff\xc2\0\x11\x08\x02\0\x04\0")

describe("preparing a file for the library", () => {
  it("knows the type by its content", () => {
    expect(kindOf(PNG)).toBe("image")
    expect(kindOf(JPEG)).toBe("image")
    expect(kindOf(bytes("RIFF\0\0\0\0WEBPVP8 "))).toBe("image")
    expect(kindOf(bytes("\0\0\0\x18ftypisom"))).toBe("video")
    expect(kindOf(bytes("\0\0\0\x18ftypqt  "))).toBe("video")
    expect(kindOf(bytes("\0\0\0\x08wide\0\0\0\0mdat"))).toBe("video")
    expect(kindOf(bytes("\0\0\0\x18ftypheic"))).toBe("heic")
    expect(kindOf(bytes("\0\0\0\x18ftypmif1\0\0\0\0heicmif1"))).toBe("heic")
    for (const audio of ["ID3", "\xff\xfb\x90", "RIFF\0\0\0\0WAVE", "\0\0\0\x18ftypM4A "]) {
      expect(kindOf(bytes(audio))).toBe("audio")
    }
    for (const brands of ["avif", "mif1\0\0\0\0avifmif1", "msf1"]) {
      expect(kindOf(bytes(`\0\0\0\x18ftyp${brands}`))).toMatchObject({
        refusal: expect.stringContaining("AVIF"),
      })
    }
    expect(kindOf(bytes("MZ"))).toMatchObject({
      refusal: expect.stringContaining("No es una foto"),
    })
  })

  it("reads the pixels without decoding", () => {
    const size = { width: 1024, height: 512 }
    expect(imageSize(PNG)).toEqual(size)
    expect(imageSize(JPEG)).toEqual(size)
    expect(imageSize(bytes("RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\xff\x03\0\xff\x01\0"))).toEqual(
      size,
    )
    expect(imageSize(bytes("RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f\xff\xc3\x7f\0"))).toEqual(size)
    expect(imageSize(bytes("RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0\x9d\x01\x2a\0\x04\0\x02"))).toEqual(
      size,
    )
    expect(imageSize(JPEG.subarray(0, 8))).toBeUndefined()
  })

  it("refuses too many pixels before it decodes them", async () => {
    const decode = vi.fn()
    vi.stubGlobal("createImageBitmap", decode)
    const bomb = PNG.slice()
    new DataView(bomb.buffer).setUint32(16, 16_000)
    new DataView(bomb.buffer).setUint32(20, 16_000)
    expect(await prepareImport(new Blob([bomb]), { convertPhoto })).toMatchObject({
      ok: false,
      message: expect.stringContaining("16000 × 16000"),
    })
    expect(decode).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it("refuses a heavy file and sends a video as it is", async () => {
    const heavy = { size: LIBRARY_LIMITS.imageBytes + 1, slice: () => new Blob([PNG]) }
    expect(await prepareImport(heavy as unknown as Blob, { convertPhoto })).toMatchObject({
      message: expect.stringContaining("30 MB"),
    })
    const video = new Blob([bytes("\0\0\0\x18ftypisom")])
    expect(await prepareImport(video, { convertPhoto })).toEqual({ ok: true, body: video })
  })

  it("hands a HEIC to the converter and keeps its refusal", async () => {
    const heic = new Blob([bytes("\0\0\0\x18ftypheic")])
    expect(await prepareImport(heic, { convertPhoto })).toMatchObject({ code: "converter_missing" })
  })

  it("reads the progress before the answer, even when it arrives cut", async () => {
    const parts = ['{"progress":{"stage":"conver', 'ting","percent":7}}\n{"fi', 'les":[]}']
    const body = new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(new TextEncoder().encode(part))
        controller.close()
      },
    })
    const progress = vi.fn()
    expect(await readAnswer(new Response(body), progress)).toEqual({ files: [] })
    expect(progress.mock.calls).toEqual([[{ stage: "converting", percent: 7 }]])
  })
})
