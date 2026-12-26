import { describe, expect, it } from "vitest"

import { audioFormat, parseImportedFiles, parseMediaTarget } from "../src/index.ts"

const head = (text: string) => Buffer.from(text, "latin1")
const AUDIO = { id: "song", type: "audio", mime: "audio/mp4", durationMs: 6000 }
const imported = (file: object) => ({ clientId: "sol", name: "tema.mp3", file })

describe("the audios of the library", () => {
  it("keeps a valid audio and rejects one of another type or without duration", () => {
    expect(parseImportedFiles([imported(AUDIO)])).toMatchObject({
      ok: true,
      value: [{ file: AUDIO }],
    })
    for (const wrong of [
      { ...AUDIO, mime: "audio/mpeg" },
      { ...AUDIO, mime: "video/mp4" },
      { ...AUDIO, durationMs: 0 },
      { ...AUDIO, durationMs: undefined },
      { ...AUDIO, id: "../song" },
    ]) {
      expect(parseImportedFiles([imported(wrong)]).ok).toBe(false)
    }
  })

  it("can be read by its address", () => {
    const target = { clientId: "sol", id: "song", mime: "audio/mp4" }
    expect(parseMediaTarget(target)).toEqual(target)
    expect(parseMediaTarget({ ...target, mime: "audio/mpeg" })).toBeUndefined()
  })

  it("are recognised by their first bytes, not by their name", () => {
    expect(audioFormat(head("ID3\x04"))).toBe("mp3")
    expect(audioFormat(head("\xff\xfb\x90"))).toBe("mp3")
    expect(audioFormat(head("RIFF\0\0\0\0WAVEfmt "))).toBe("wav")
    expect(audioFormat(head("\0\0\0\x18ftypM4A "))).toBe("mov")
    expect(audioFormat(head("\0\0\0\x18ftypisom"), "nota.M4A")).toBe("mov")
    expect(audioFormat(head("\0\0\0\x18ftypisom"), "clip.mp4")).toBeUndefined()
    expect(audioFormat(head("<html>"), "tema.mp3")).toBeUndefined()
  })
})

describe("the recreations of the library", () => {
  it("keep the post they come from and refuse a wrong one", () => {
    const file = { id: "copy", type: "image", mime: "image/png", width: 1080, height: 1350 }
    const entry = { ...imported(file), recreates: "post" }
    expect(parseImportedFiles([entry])).toMatchObject({ ok: true, value: [{ recreates: "post" }] })
    expect(parseImportedFiles([{ ...entry, recreates: "../x" }]).ok).toBe(false)
  })
})

describe("the photos made with AI", () => {
  it("keep their mark, and the files without it read the same", () => {
    const file = { id: "photo", type: "image", mime: "image/png", width: 1122, height: 1402 }
    const from = [{ id: "original", name: "Pan" }]
    const entry = { ...imported(file), from, madeWithAi: true }
    expect(parseImportedFiles([entry])).toEqual({ ok: true, value: [entry] })
    expect(parseImportedFiles([imported(file)])).toEqual({ ok: true, value: [imported(file)] })
    expect(parseImportedFiles([{ ...imported(file), madeWithAi: "yes" }])).toEqual({
      ok: true,
      value: [imported(file)],
    })
  })
})

describe("the pictures from the internet", () => {
  it("keep their address and page, and lose an origin that cannot be opened", () => {
    const file = { id: "photo", type: "image", mime: "image/png", width: 1122, height: 1402 }
    const web = { image: "https://sol.test/pan.png?v=1", page: "http://sol.test" }
    const entry = { ...imported(file), web }
    expect(parseImportedFiles([entry])).toEqual({ ok: true, value: [entry] })
    for (const image of [
      "javascript:alert(1)",
      "https://user:pass@sol.test/a.png",
      "",
      undefined,
    ]) {
      expect(parseImportedFiles([{ ...entry, web: { image } }])).toEqual({
        ok: true,
        value: [imported(file)],
      })
    }
    const { image } = web
    expect(parseImportedFiles([{ ...entry, web: { image, page: "file:///a" } }])).toEqual({
      ok: true,
      value: [{ ...entry, web: { image } }],
    })
  })
})
