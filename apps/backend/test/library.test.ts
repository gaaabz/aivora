import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { LIBRARY_LIMITS, type LibraryFile, type PieceMediaFile } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ClientsStore } from "../src/clients/clients-store.ts"
import { storeDesigned } from "../src/designs/design-source.ts"
import { cancelled, LibraryStore } from "../src/library/library-store.ts"
import { createMediaConverter, type MediaConverter } from "../src/library/media-converter.ts"
import { LotesStore } from "../src/lotes/lotes-store.ts"
import { startServer } from "../src/server.ts"
import { readTranscript, writeTranscript } from "../src/videos/speech.ts"
import { removeData } from "./lib/database.ts"
import { box, mp4Of } from "./lib/mp4.ts"
import { chunk, realPng } from "./lib/png.ts"

const PLACE = "+40.4168-003.7038/"

let dir: string
let sol: string
let luna: string
let clients: ClientsStore
let lotes: LotesStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-library-"))
  clients = new ClientsStore({ dir })
  const add = (name: string) =>
    clients.save({ name, initials: "CL", color: "#22C55E", brandNotes: "" }).at(-1)?.id as string
  sol = add("Sol")
  luna = add("Luna")
  lotes = new LotesStore({ dir, clients })
})

afterEach(() => {
  removeData(dir)
})

const NO_FFMPEG = createMediaConverter({ tools: () => undefined })
const open = (converter: MediaConverter = NO_FFMPEG) =>
  new LibraryStore({ dir, clients, lotes, converter })
const MOV = box("ftyp", Buffer.from("qt  "))
const HEIC = box("ftyp", Buffer.from("heic\0\0\0\0mif1heic"))
const hevcMp4 = () => {
  const sample = Buffer.concat([Buffer.alloc(8), box("hvc1", Buffer.alloc(8))])
  const track = box("trak", box("mdia", box("minf", box("stbl", box("stsd", sample)))))
  return mp4Of(1920, 1080, 4000, [track])
}
const fakeConverter = (changes: Partial<MediaConverter> = {}): MediaConverter => ({
  photo: async (_input, output) => writeFileSync(output, realPng(20, 10)),
  video: async (_input, output, _signal, onProgress) => {
    onProgress({ stage: "converting", percent: 40 })
    writeFileSync(output, mp4Of(1080, 1920, 4000))
  },
  audio: async (_input, output) => {
    writeFileSync(output, "clean audio")
    return 6000
  },
  work: () => Promise.reject(new Error("unused")),
  close: async () => undefined,
  ...changes,
})
const stream = (data: Buffer) => Readable.from([data])
const fileOf = (clientId: string, name: string) => join(dir, "media", clientId, name)
const waiting = () => {
  const imports = join(dir, "library-imports")
  return existsSync(imports) ? readdirSync(imports) : []
}

describe("the library of a client", () => {
  it("keeps recreations apart from the photos and out of the pieces", async () => {
    const library = open()
    const { file } = await library.add(sol, "foto.png", stream(realPng(20, 10)))
    const copy = await library.add(sol, "copia.png", stream(realPng(20, 10)))
    await library.remove({ clientId: sol, id: copy.file.id, confirmed: true })
    writeFileSync(fileOf(sol, `${copy.file.id}.png`), realPng(20, 10))
    library.keepRecreation({ ...copy, recreates: file.id })
    expect(
      open()
        .list(sol)
        .map((entry) => entry.file.id),
    ).toEqual([file.id])
    expect(open().recreations(sol)).toMatchObject([{ recreates: file.id }])
    expect(open().isRecreation(sol, copy.file.id)).toBe(true)
    expect(open().isRecreation(luna, copy.file.id)).toBe(false)

    const guarded = new LotesStore({
      dir,
      clients,
      isRecreation: (clientId, id) => library.isRecreation(clientId, id),
    })
    const piece = { network: "instagram", format: "post", text: "Hola", hashtags: [] } as const
    const saveWith = (media: LibraryFile) =>
      guarded.apply("person", {
        kind: "create",
        clientId: sol,
        pieces: [{ ...piece, media: [media as PieceMediaFile] }],
      })
    expect(() => saveWith(copy.file)).toThrow("recreación")
    expect(saveWith(file).pieces).toHaveLength(1)
  })

  it("keeps a clean copy that survives a restart, only for its client", async () => {
    const photo = realPng(20, 10, [chunk("eXIf", Buffer.from(PLACE)), chunk("tEXt", "GPS")])
    const { file } = await open().add(sol, " mi\u0000 foto\u202e.png ", stream(photo))
    expect(file).toMatchObject({ type: "image", mime: "image/png", width: 20, height: 10 })
    expect(readFileSync(fileOf(sol, `${file.id}.png`))).toEqual(realPng(20, 10))
    expect(open().list(sol)).toEqual([{ clientId: sol, name: "mi foto .png", file }])
    expect(open().list(luna)).toEqual([])
    expect(open().list("../clients")).toEqual([])
    expect(waiting()).toEqual([])
  })

  it("erases the location and the metadata tracks of a video", async () => {
    const handler = Buffer.from("\0\0\0\0\0\0\0\0meta", "latin1")
    const video = Buffer.concat([
      mp4Of(1920, 1080, 4000, [
        box("udta", box("\xa9xyz", Buffer.from(PLACE))),
        box("trak", box("mdia", box("hdlr", handler)), Buffer.from(PLACE)),
      ]),
      box("uuid", Buffer.from(PLACE)),
    ])
    const { file } = await open().add(sol, "clip.mp4", stream(video))
    expect(file).toMatchObject({ type: "video", width: 1920, height: 1080, durationMs: 4000 })
    const saved = readFileSync(fileOf(sol, `${file.id}.mp4`))
    expect(saved).toHaveLength(video.length)
    expect(saved.includes(PLACE)).toBe(false)
  })

  it("remembers where an edited video comes from, and keeps nothing of a failed one", async () => {
    const from = [{ id: "one", name: "clip.mp4" }]
    const made = await open().made(sol, "Corto", from, async (output) => {
      writeFileSync(output, mp4Of(1080, 1920, 4000))
    })
    expect(open().list(sol)).toEqual([{ clientId: sol, name: "Corto", file: made.file, from }])
    const failed = open().made(sol, "Roto", from, async (output) => {
      writeFileSync(output, "half")
      throw cancelled()
    })
    await expect(failed).rejects.toMatchObject({ code: "cancelled" })
    expect(open().list(sol)).toHaveLength(1)
    expect(waiting()).toEqual([])
  })

  it("refuses by content and leaves nothing behind", async () => {
    const png = realPng(20, 10)
    const broken = Buffer.from(png)
    broken.writeUInt8(broken.readUInt8(45) ^ 0xff, 45)
    const cases: readonly (readonly [Buffer, string])[] = [
      [Buffer.from("MZ not an image"), "unsupported_type"],
      [Buffer.alloc(0), "unsupported_type"],
      [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "unsupported_type"],
      [MOV, "converter_missing"],
      [hevcMp4(), "converter_missing"],
      [HEIC, "unsupported_type"],
      [png.subarray(0, -4), "invalid_file"],
      [broken, "invalid_file"],
      [mp4Of(1920, 1080, 4000).subarray(0, -3), "invalid_file"],
      [realPng(LIBRARY_LIMITS.storedSide + 1, 1), "too_large"],
    ]
    for (const [data, code] of cases) {
      await expect(open().add(sol, "foto.png", stream(data))).rejects.toMatchObject({ code })
    }
    await expect(open().add("nadie", "a", stream(png))).rejects.toMatchObject({
      code: "unknown_client",
    })
    expect(open().list(sol)).toEqual([])
    expect(existsSync(join(dir, "media", sol))).toBe(false)
    expect(waiting()).toEqual([])
  })

  it("converts a MOV and an HEVC MP4, and leaves an H.264 MP4 alone", async () => {
    let conversions = 0
    const library = open(
      fakeConverter({
        video: async (_input, output) => {
          conversions += 1
          writeFileSync(output, mp4Of(1080, 1920, 4000))
        },
      }),
    )
    for (const [data, expected] of [
      [MOV, 1],
      [hevcMp4(), 2],
      [mp4Of(1920, 1080, 4000), 2],
    ] as const) {
      await library.add(sol, "clip.mov", stream(data))
      expect(conversions).toBe(expected)
    }
    expect(library.list(sol).map(({ file }) => "width" in file && file.width)).toEqual([
      1080, 1080, 1920,
    ])
    expect(waiting()).toEqual([])
  })

  it("keeps an audio only as the clean copy that FFmpeg wrote", async () => {
    const library = open(fakeConverter())
    for (const [name, data] of [
      ["a.mp3", Buffer.from("ID3 with a private title")],
      ["b.wav", Buffer.from("RIFF\0\0\0\0WAVEfmt ")],
      ["c.m4a", box("ftyp", Buffer.from("M4A "))],
      ["d.m4a", box("ftyp", Buffer.from("isom"))],
    ] as const) {
      const { file } = await library.add(sol, name, stream(data))
      expect(file).toEqual({ id: file.id, type: "audio", mime: "audio/mp4", durationMs: 6000 })
      expect(readFileSync(fileOf(sol, `${file.id}.m4a`), "utf8")).toBe("clean audio")
    }
    expect(open().list(sol)).toHaveLength(4)
    expect(waiting()).toEqual([])
    await expect(open().add(sol, "a.mp3", stream(Buffer.from("ID3")))).rejects.toMatchObject({
      code: "converter_missing",
    })
  })

  it("deletes with a video the text of what is said in it", async () => {
    const library = open()
    const { file } = await library.add(sol, "clip.mp4", stream(mp4Of(1920, 1080, 4000)))
    const text = fileOf(sol, `${file.id}.speech.json`)
    writeFileSync(text, "{}")
    writeTranscript(dir, sol, file.id, { language: "es", lines: [] })
    expect(readTranscript(dir, sol, file.id)).toBeDefined()
    await library.remove({ clientId: sol, id: file.id, confirmed: false })
    expect(existsSync(text)).toBe(false)
    expect(readTranscript(dir, sol, file.id)).toBeUndefined()
  })

  it("keeps nothing of a cancelled conversion", async () => {
    const stop = new AbortController()
    const library = open(
      fakeConverter({
        video: async (_input, output) => {
          writeFileSync(output, "half")
          stop.abort()
          throw cancelled()
        },
      }),
    )
    const work = { signal: stop.signal, onProgress: () => undefined }
    await expect(library.add(sol, "a.mov", stream(MOV), work)).rejects.toMatchObject({
      code: "cancelled",
    })
    expect(library.list(sol)).toEqual([])
    expect(waiting()).toEqual([])
  })

  it("returns a HEIC as a clean PNG and keeps no copy", async () => {
    const photo = realPng(20, 10, [chunk("eXIf", Buffer.from(PLACE))])
    const library = open(
      fakeConverter({ photo: async (_input, output) => writeFileSync(output, photo) }),
    )
    const { signal } = new AbortController()
    expect(await library.photo(stream(HEIC), signal)).toEqual(realPng(20, 10))
    await expect(library.photo(stream(realPng(1, 1)), signal)).rejects.toMatchObject({
      code: "unsupported_type",
    })
    expect(waiting()).toEqual([])
  })

  it("stops a file that is longer than it may be", async () => {
    const block = Buffer.alloc(8 * 1024 * 1024)
    const endless = Readable.from(
      (function* () {
        for (;;) yield block
      })(),
    )
    await expect(open().add(sol, "clip.mp4", endless)).rejects.toMatchObject({ code: "too_large" })
    expect(waiting()).toEqual([])
  })

  it("offers an attached photo only to its conversation until it is saved", async () => {
    const library = open()
    await library.attach("main", "foto.png", stream(realPng(20, 10)))
    const [attached] = library.attached("main")
    const id = attached?.file.id
    expect(library.attached("new-2")).toEqual([])
    expect(library.list(sol)).toEqual([])
    await expect(library.saveAttached("new-2", sol, id)).rejects.toMatchObject({
      code: "unknown_media",
    })
    const saved = { clientId: sol, name: "foto.png", file: attached?.file }
    expect(await library.saveAttached("main", sol, id)).toEqual(saved)
    expect(library.attached("main")).toEqual([])
    expect(open().list(sol)).toEqual([saved])
    expect(waiting()).toEqual([])
  })

  it("does not delete an image that the brand of the client uses", async () => {
    const library = new LibraryStore({
      dir,
      clients,
      lotes,
      converter: NO_FFMPEG,
      inBrand: () => true,
    })
    const { file } = await library.add(sol, "logo.png", stream(realPng(20, 10)))
    await expect(
      library.remove({ clientId: sol, id: file.id, confirmed: false }),
    ).rejects.toMatchObject({ code: "in_use" })
    expect(existsSync(fileOf(sol, `${file.id}.png`))).toBe(true)
  })

  it("deletes the copy, and keeps the file while a piece or a design needs it", async () => {
    const library = open()
    const add = async () => (await library.add(sol, "foto.png", stream(realPng(20, 10)))).file
    const free = await add()
    const placed = await add()
    const drawn = await add()
    const design = { id: "design", type: "image", mime: "image/png", width: 1, height: 1 } as const
    const source = { html: `<img src="${drawn.id}">`, css: "img{}", width: 1, height: 1 }
    storeDesigned(dir, { clientId: sol, id: "design", mime: "image/png" }, realPng(1, 1), source)
    const content = { network: "instagram", format: "post", text: "", hashtags: [] } as const
    lotes.apply("person", {
      kind: "create",
      clientId: sol,
      pieces: [
        { ...content, media: [placed as PieceMediaFile] },
        { ...content, media: [design] },
      ],
    })
    const remove = (id: string, confirmed = false) =>
      library.remove({ clientId: sol, id, confirmed })
    await expect(library.remove({ clientId: luna, id: free.id, confirmed: true })).rejects.toThrow()
    await remove(free.id)
    expect(existsSync(fileOf(sol, `${free.id}.png`))).toBe(false)
    for (const { id } of [placed, drawn]) {
      await expect(remove(id)).rejects.toMatchObject({ code: "in_use" })
      await remove(id, true)
      expect(existsSync(fileOf(sol, `${id}.png`))).toBe(true)
    }
    expect(open().list(sol)).toEqual([])
  })
})

describe("the library routes", () => {
  const headers = { authorization: "Bearer launch", origin: "http://localhost:5173" }

  it("streams the progress of a video and answers a HEIC with a PNG", async () => {
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      library: { dir, store: open(fakeConverter()) },
    })
    const base = `http://127.0.0.1:${server.port}/library`
    const post = (path: string, data: Buffer, sent: Record<string, string> = headers) =>
      fetch(`${base}/${path}`, { method: "POST", headers: sent, body: new Uint8Array(data) })
    try {
      const lines = (await (await post(`files?client=${sol}&name=a.mov`, MOV)).text()).split("\n")
      expect(lines.map((line) => JSON.parse(line))).toMatchObject([
        { progress: { stage: "converting", percent: 40 } },
        { files: [{ name: "a.mov" }] },
      ])
      const photo = await post("photo", HEIC)
      expect(photo.headers.get("content-type")).toBe("image/png")
      expect(Buffer.from(await photo.arrayBuffer())).toEqual(realPng(20, 10))
      expect((await post("photo", Buffer.from("hola"))).status).toBe(415)
      expect((await post("photo", HEIC, {})).status).toBe(401)
      expect((await fetch(`${base}/photo`, { headers })).status).toBe(405)
    } finally {
      await server.close()
    }
  })

  it("imports, lists, serves and deletes with the bearer only", async () => {
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      library: { dir, store: open() },
    })
    const base = `http://127.0.0.1:${server.port}/library`
    const send = (query: string, data: Buffer) =>
      fetch(`${base}/files?${query}`, { method: "POST", headers, body: new Uint8Array(data) })
    try {
      expect((await fetch(base)).status).toBe(401)
      expect((await fetch(`${base}/files`, { method: "POST", body: "x" })).status).toBe(401)
      const added = await send(`client=${sol}&name=clip.mp4`, mp4Of(1080, 1920, 4000))
      expect(added.status).toBe(200)
      const { files } = (await added.json()) as { files: { file: { id: string } }[] }
      expect(await (await fetch(base, { headers })).json()).toEqual({ files })
      const id = files[0]?.file.id as string
      const read = (client: string, mime = "video/mp4") =>
        fetch(`${base}/files?${new URLSearchParams({ client, id, mime })}`, { headers })
      expect(Buffer.from(await (await read(sol)).arrayBuffer())).toEqual(mp4Of(1080, 1920, 4000))
      expect((await read(luna)).status).toBe(404)
      expect((await read("..")).status).toBe(404)
      expect((await send(`client=${sol}&name=a.png`, Buffer.from("hola"))).status).toBe(415)
      expect((await send("client=../x&name=a.png", realPng(1, 1))).status).toBe(400)
      expect(await (await send("thread=main&name=a.png", realPng(1, 1))).json()).toEqual({
        files: [],
      })
      const remove = (body: string) => fetch(base, { method: "POST", headers, body })
      expect((await remove("{")).status).toBe(400)
      expect((await remove(JSON.stringify({ clientId: luna, id }))).status).toBe(404)
      const removed = await remove(JSON.stringify({ clientId: sol, id }))
      expect(await removed.json()).toEqual({ files: [] })
    } finally {
      await server.close()
    }
  })
})
