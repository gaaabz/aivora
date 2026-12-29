import { describe, expect, it } from "vitest"

import {
  audioArgs,
  audioSeconds,
  createMediaConverter,
  photoArgs,
  photoSource,
  videoArgs,
  videoSource,
} from "../src/library/media-converter.ts"

const disposition = { default: 1 }
const thumbnail = { index: 48, codec_type: "video", width: 320, height: 240 }
const grid = (width: number, height: number, coded = [4096, 3072]) => ({
  index: 0,
  type: "Tile Grid",
  disposition,
  components: [{ width, height, coded_width: coded[0], coded_height: coded[1] }],
})
const video = (changes: object = {}, format: object = {}) =>
  JSON.stringify({
    streams: [{ index: 1, codec_type: "video", width: 1920, height: 1080, ...changes }],
    format,
  })
const failure = (work: () => unknown) => {
  try {
    work()
  } catch (error) {
    return (error as { code: string }).code
  }
  return undefined
}

describe("the photo that is converted", () => {
  it("is the whole grid, never a tile, the thumbnail or the gain map", () => {
    const gain = { ...grid(4032, 3024), index: 1, type: "Gain Map" }
    const report = { streams: [thumbnail], stream_groups: [gain, grid(4032, 3024)] }
    expect(photoSource(JSON.stringify(report))).toEqual({ label: "0:g:0" })
    const single = { streams: [thumbnail, { ...thumbnail, index: 3, disposition }] }
    expect(photoSource(JSON.stringify(single))).toEqual({ label: "0:3" })
  })

  it("is refused by its pixels before it is decoded", () => {
    const code = (group: object) =>
      failure(() => photoSource(JSON.stringify({ stream_groups: [group] })))
    expect(code(grid(16_000, 16_000))).toBe("too_large")
    expect(code(grid(100, 100, [60_000, 60_000]))).toBe("invalid_file")
    expect(failure(() => photoSource("{}"))).toBe("invalid_file")
    expect(failure(() => photoSource("cut"))).toBe("invalid_file")
  })
})

describe("the video that is converted", () => {
  it("has a duration within the limit", () => {
    expect(videoSource(video({}, { duration: "4.5" }))).toMatchObject({ index: 1, seconds: 4.5 })
    expect(failure(() => videoSource(video({ duration: "601" })))).toBe("too_large")
    expect(failure(() => videoSource(video({ duration: "4", width: 90_000 })))).toBe("too_large")
    expect(failure(() => videoSource(video()))).toBe("invalid_file")
  })

  it("is never its cover, and says its frame rate and whether it has sound", () => {
    const cover = { index: 0, codec_type: "video", disposition: { attached_pic: 1 } }
    const main = { index: 1, codec_type: "video", width: 640, height: 360, duration: "4" }
    const read = (...streams: object[]) => videoSource(JSON.stringify({ streams }))
    expect(
      read(cover, { ...main, avg_frame_rate: "30000/1001" }, { index: 2, codec_type: "audio" }),
    ).toMatchObject({ index: 1, rate: "30000/1001", sound: true })
    expect(read({ ...main, avg_frame_rate: "0/0" })).toMatchObject({ rate: "30/1", sound: false })
  })

  it("is tone-mapped only when it is HDR", () => {
    const color = (transfer: string, primaries: string) =>
      videoSource(
        video({
          duration: "4",
          color_transfer: transfer,
          color_primaries: primaries,
          color_space: "bt709",
        }),
      ).color
    expect(color("arib-std-b67", "bt2020")).toContain("tonemap")
    expect(color("smpte2084", "bt2020")).toContain("tonemap")
    expect(color("bt709", "smpte432")).toBe("zscale=p=bt709:t=bt709:m=bt709:r=tv")
    expect(color("unknown", "bt709")).toBe("")
  })
})

describe("the audio that is converted", () => {
  it("has sound and a duration within the limit", () => {
    const read = (duration: string, codec_type = "audio") =>
      audioSeconds(JSON.stringify({ streams: [{ codec_type }], format: { duration } }))
    expect(read("180.5")).toBe(180.5)
    expect(failure(() => read("601"))).toBe("too_large")
    expect(failure(() => read("0"))).toBe("invalid_file")
    expect(failure(() => read("10", "video"))).toBe("invalid_file")
  })

  it("is read as one format and loses its cover and its metadata", () => {
    const line = audioArgs("in", "out", "mp3").join(" ")
    for (const part of [
      "-protocol_whitelist file,pipe",
      "-format_whitelist mp3 -f mp3",
      "-map 0:a:0 -vn",
      "-map_metadata -1",
    ]) {
      expect(line).toContain(part)
    }
  })
})

describe("the FFmpeg calls", () => {
  it("read only local files with the expected format and carry no metadata", () => {
    const source = { index: 1, seconds: 4, color: "" }
    const photo = photoArgs("in", "out", { label: "0:g:0" })
    const clip = videoArgs("in", "out", source)
    for (const args of [photo, clip]) {
      const line = args.join(" ")
      for (const part of [
        "-nostdin",
        "-protocol_whitelist file,pipe",
        "-f mov",
        "-i file:in",
        "-map_metadata -1",
        "-dn",
      ]) {
        expect(line).toContain(part)
      }
    }
  })

  it("read a WebP only as a WebP and keep its transparency", () => {
    const stream = { index: 0, codec_type: "video", width: 64, height: 32 }
    const source = photoSource(JSON.stringify({ streams: [stream] }), "webp_pipe")
    expect(source).toEqual({ label: "0:0" })
    const line = photoArgs("in", "out", source, "webp_pipe").join(" ")
    expect(line).toContain("-format_whitelist webp_pipe -f webp_pipe -codec_whitelist webp")
    expect(line).toContain("format=rgba")
  })

  it("lower the bitrate of a long video so that it fits", () => {
    const rate = (seconds: number) => {
      const args = videoArgs("in", "out", { index: 0, seconds, color: "" })
      return Number.parseInt(args[args.indexOf("-maxrate") + 1] as string, 10)
    }
    expect(rate(10)).toBe(10_000)
    expect(((rate(600) + 160) * 1000 * 600) / 8).toBeLessThan(200 * 1024 * 1024)
  })
})

describe("the converter", () => {
  it("says where to install FFmpeg when it is missing", async () => {
    const converter = createMediaConverter({ tools: () => undefined })
    await expect(converter.photo("a", "b", new AbortController().signal)).rejects.toMatchObject({
      code: "converter_missing",
      message: expect.stringContaining("Ajustes › Vídeo e imágenes"),
    })
  })

  it("runs one job at a time and says what FFmpeg is missing for", async () => {
    const { signal } = new AbortController()
    const missing = createMediaConverter({ tools: () => undefined })
    await expect(missing.work(signal, async () => 1)).rejects.toMatchObject({
      code: "converter_missing",
      message: expect.stringContaining("editar vídeos"),
    })
    const unsupported = createMediaConverter({ tools: () => undefined, supported: false })
    await expect(unsupported.work(signal, async () => 1)).rejects.toMatchObject({
      code: "library_failed",
      message: expect.stringContaining("Windows de 64 bits"),
    })
    const converter = createMediaConverter({ tools: () => ({ ffmpeg: "a", ffprobe: "b" }) })
    const order: string[] = []
    const job = (name: string) =>
      converter.work(signal, async () => {
        order.push(`${name} starts`)
        await Promise.resolve()
        order.push(`${name} ends`)
      })
    await Promise.all([job("one"), job("two")])
    expect(order).toEqual(["one starts", "one ends", "two starts", "two ends"])
  })

  it("starts nothing for a cancelled request or after closing", async () => {
    const tools = () => ({ ffmpeg: "missing", ffprobe: "missing" })
    const converter = createMediaConverter({ tools })
    const code = (signal: AbortSignal) => converter.photo("a", "b", signal)
    await expect(code(AbortSignal.abort())).rejects.toMatchObject({ code: "cancelled" })
    await converter.close()
    await expect(code(new AbortController().signal)).rejects.toMatchObject({ code: "cancelled" })
  })
})
