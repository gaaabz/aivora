import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import type { Client, NewPiece, Piece, PieceMedia } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ClientFolders } from "../src/client-folder/client-folders.ts"
import { cleanName, folderError } from "../src/client-folder/folder-files.ts"
import { ClientsStore } from "../src/clients/clients-store.ts"
import { writeRecord } from "../src/database.ts"
import { LibraryStore } from "../src/library/library-store.ts"
import { createMediaConverter } from "../src/library/media-converter.ts"
import { LotesStore } from "../src/lotes/lotes-store.ts"
import { startServer } from "../src/server.ts"
import { removeData } from "./lib/database.ts"

const DRAFT = { name: "Café Sol", initials: "S", color: "#22C55E", brandNotes: "nota-interna" }
const SCHEDULE = { date: "2030-03-04", time: "09:30", timeZone: "America/Lima" }

interface Answered {
  readonly status: unknown
  readonly place: { readonly path: string; readonly isFile: boolean }
}

const WAIT = { timeout: 5000, interval: 20 }

interface Aivora {
  readonly clients: ClientsStore
  readonly lotes: LotesStore
  readonly folders: ClientFolders
}

let base: string
let dir: string
let documents: string
let running: ClientFolders[]

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "aivora-folder-"))
  dir = join(base, "data")
  documents = join(base, "Documentos")
  mkdirSync(dir)
  mkdirSync(documents)
  running = []
})

afterEach(async () => {
  await Promise.all(running.map((folders) => folders.close()))
  removeData(dir)
  rmSync(base, { recursive: true, force: true })
})

function launch(): Aivora {
  let folders: ClientFolders | undefined
  const onChange = (clientId: string) => folders?.changed(clientId)
  const clients = new ClientsStore({
    dir,
    documents,
    onSaved: (client, isNew, hasOwnFolder) => {
      if (isNew) folders?.accept(client, !hasOwnFolder)
      else onChange(client.id)
    },
  })
  const lotes = new LotesStore({ dir, clients, onChange })
  const library = new LibraryStore({
    dir,
    clients,
    lotes,
    converter: createMediaConverter({ tools: () => undefined }),
    onChange,
  })
  folders = new ClientFolders({ dir, clients, lotes, library, settleMs: 1, retryMs: 50 })
  running.push(folders)
  folders.start()
  return { clients, lotes, folders }
}

function image(clientId: string, id: string, content = id): PieceMedia {
  mkdirSync(join(dir, "media", clientId), { recursive: true })
  writeFileSync(join(dir, "media", clientId, `${id}.png`), content)
  return { id, type: "image", mime: "image/png", width: 1080, height: 1080 }
}

function create({ lotes }: Aivora, clientId: string, piece: Partial<NewPiece> = {}): Piece {
  const { pieces } = lotes.apply("agent", {
    kind: "create",
    clientId,
    pieces: [
      {
        network: "instagram",
        format: "post",
        text: "Pan recién hecho\nVen hoy",
        hashtags: ["#pan"],
        media: [],
        schedule: SCHEDULE,
        ...piece,
      },
    ],
  })
  return pieces[0] as Piece
}

function edit({ lotes }: Aivora, piece: Piece, change: Partial<NewPiece>): Piece {
  const { network, format, text, hashtags, media } = piece
  const content = { network, format, text, hashtags, media, schedule: SCHEDULE, ...change }
  const command = { kind: "edit", pieceId: piece.id, revision: piece.revision, content } as const
  return lotes.apply("person", command).pieces[0] as Piece
}

function filesIn(folder: string): readonly string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll("\\", "/"),
    )
    .sort()
}

async function idle({ folders }: Aivora, clientId: string): Promise<void> {
  await vi.waitFor(async () => {
    expect(await folders.status(clientId)).toMatchObject({ state: "on", pending: false })
  }, WAIT)
}

const PIECE = "Piezas/2030-03-04 Pan recién hecho/2030-03-04 Pan recién hecho"

describe("the folder of a new client", () => {
  it("is created in Documents without asking and keeps each piece together", async () => {
    const aivora = launch()
    const client = aivora.clients.save(DRAFT)[0] as Client
    expect(client.folder).toBe(join(documents, "Aivora", "Café Sol"))
    const folder = client.folder as string
    create(aivora, client.id, { media: [image(client.id, "one")] })
    create(aivora, client.id, { network: "linkedin", text: "Solo texto" })
    await idle(aivora, client.id)
    expect(filesIn(folder)).toEqual([
      `${PIECE}.md`,
      `${PIECE}.png`,
      "Textos/2030-03-04 Solo texto.md",
    ])
    const text = readFileSync(join(folder, `${PIECE}.md`), "utf8")
    for (const part of ["Ven hoy", "#pan", "2030-03-04 09:30", "Instagram"]) {
      expect(text).toContain(part)
    }
    expect(readdirSync(folder).sort()).toEqual(
      ["Documentos", "Imágenes", "Piezas", "Textos", "Vídeos"].sort(),
    )
    expect(text).not.toContain(DRAFT.brandNotes)
  })

  it("never shares a folder that is already there", () => {
    const aivora = launch()
    mkdirSync(join(documents, "Aivora", "Café Sol"), { recursive: true })
    const names = [aivora.clients.save(DRAFT), aivora.clients.save(DRAFT)]
      .map((clients) => clients.at(-1)?.folder ?? "")
      .map((folder) => basename(folder))
    expect(names).toEqual(["Café Sol (2)", "Café Sol (3)"])
  })

  it("saves only what Aivora made of the library", async () => {
    const aivora = launch()
    const client = aivora.clients.save(DRAFT)[0] as Client
    const [own, made] = [image(client.id, "own"), image(client.id, "made")]
    const files = [
      { clientId: client.id, name: "Mi foto", file: own },
      { clientId: client.id, name: "Foto nueva", file: made, madeWithAi: true },
    ]
    writeRecord(dir, `media/${client.id}/library.json`, JSON.stringify({ version: 1, files }))
    aivora.folders.changed(client.id)
    await idle(aivora, client.id)
    expect(filesIn(client.folder as string)).toEqual([
      expect.stringMatching(/^Imágenes\/\d{4}-\d{2}-\d{2} Foto nueva\.png$/),
    ])
  })

  it("stays with its files when the client is renamed", async () => {
    const aivora = launch()
    const client = aivora.clients.save(DRAFT)[0] as Client
    create(aivora, client.id, { media: [image(client.id, "one")] })
    await idle(aivora, client.id)
    const before = filesIn(client.folder as string)
    const renamed = aivora.clients.save({ ...client, name: "Luna" })[0]
    await idle(aivora, client.id)
    expect(renamed?.folder).toBe(client.folder)
    expect(filesIn(client.folder as string)).toEqual(before)
  })
})

describe("the files of the folder", () => {
  it("gives equal titles different names", async () => {
    const aivora = launch()
    const { id, folder = "" } = aivora.clients.save(DRAFT)[0] as Client
    create(aivora, id, { media: [image(id, "one")] })
    create(aivora, id, { media: [image(id, "two")] })
    await idle(aivora, id)
    const images = filesIn(folder).filter((file) => file.endsWith(".png"))
    expect(images.map((file) => readFileSync(join(folder, file), "utf8")).sort()).toEqual([
      "one",
      "two",
    ])
  })

  it("follows the changes of a piece", async () => {
    const aivora = launch()
    const { id, folder = "" } = aivora.clients.save(DRAFT)[0] as Client
    const piece = create(aivora, id, { media: [image(id, "one")] })
    await idle(aivora, id)
    edit(aivora, piece, { text: "Pan nuevo", media: [image(id, "two")] })
    await idle(aivora, id)
    expect(filesIn(folder)).toEqual([`${PIECE}.md`, `${PIECE}.png`])
    expect(readFileSync(join(folder, `${PIECE}.png`), "utf8")).toBe("two")
    expect(readFileSync(join(folder, `${PIECE}.md`), "utf8")).toContain("Pan nuevo")
  })

  it("never writes over what the person changed", async () => {
    const aivora = launch()
    const { id, folder = "" } = aivora.clients.save(DRAFT)[0] as Client
    const piece = create(aivora, id, { media: [image(id, "one")] })
    await idle(aivora, id)
    writeFileSync(join(folder, `${PIECE}.png`), "mine")
    writeFileSync(join(folder, `${PIECE}.md`), "my text")
    edit(aivora, piece, { text: "Pan nuevo", media: [image(id, "two")] })
    await idle(aivora, id)
    expect(readFileSync(join(folder, `${PIECE}.png`), "utf8")).toBe("mine")
    expect(readFileSync(join(folder, `${PIECE}.md`), "utf8")).toBe("my text")
    expect(readFileSync(join(folder, `${PIECE} (2).png`), "utf8")).toBe("two")
    expect(readFileSync(join(folder, `${PIECE} (2).md`), "utf8")).toContain("Pan nuevo")
  })

  it("does not copy again after a restart, even what the person moved or deleted", async () => {
    const first = launch()
    const { id, folder = "" } = first.clients.save(DRAFT)[0] as Client
    create(first, id, { media: [image(id, "one")] })
    await idle(first, id)
    await first.folders.close()
    rmSync(join(folder, `${PIECE}.png`))
    renameSync(join(folder, `${PIECE}.md`), join(folder, "movido.md"))
    const second = launch()
    await idle(second, id)
    expect(filesIn(folder)).toEqual(["movido.md"])
    create(second, id, { text: "Otra", media: [image(id, "two")] })
    await idle(second, id)
    expect(filesIn(folder)).toHaveLength(3)
  })

  it("recognizes its files when the person moves the whole folder", async () => {
    const aivora = launch()
    const client = aivora.clients.save(DRAFT)[0] as Client
    create(aivora, client.id, { media: [image(client.id, "one")] })
    await idle(aivora, client.id)
    const moved = join(base, "movida")
    renameSync(client.folder as string, moved)
    aivora.clients.save({ ...client, folder: moved })
    await idle(aivora, client.id)
    expect(filesIn(moved)).toEqual([`${PIECE}.md`, `${PIECE}.png`])
    expect(existsSync(client.folder as string)).toBe(false)
  })

  it("does not follow a link out of the folder", async () => {
    const aivora = launch()
    const outside = join(base, "fuera")
    const folder = join(base, "elegida")
    mkdirSync(outside)
    mkdirSync(folder)
    symlinkSync(outside, join(folder, "Piezas"), "junction")
    const { id } = aivora.clients.save({ ...DRAFT, folder })[0] as Client
    create(aivora, id, { media: [image(id, "one")] })
    await vi.waitFor(async () => {
      expect(await aivora.folders.status(id)).toMatchObject({
        notice: expect.stringContaining("enlace"),
      })
    }, WAIT)
    expect(filesIn(outside)).toEqual([])
  })
})

describe("a client from before", () => {
  it("receives nothing until the person accepts, and says the space it needs", async () => {
    const old = new ClientsStore({ dir })
    const chosen = join(base, "elegida")
    mkdirSync(chosen)
    writeFileSync(join(chosen, "mio.txt"), "mio")
    const withFolder = old.save({ ...DRAFT, folder: chosen })[0] as Client
    const without = old.save({ ...DRAFT, name: "Luna" })[1] as Client
    const aivora = launch()
    for (const { id } of [withFolder, without]) {
      create(aivora, id, { media: [image(id, "one", "x".repeat(5000))] })
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(filesIn(chosen)).toEqual(["mio.txt"])
    expect(readdirSync(documents)).toEqual([])
    const offer = await aivora.folders.status(withFolder.id)
    expect(offer).toMatchObject({ state: "offer", folder: chosen, files: 2 })
    expect(offer?.state === "offer" && offer.bytes).toBeGreaterThan(5000)

    aivora.folders.fill(withFolder.id)
    aivora.folders.fill(without.id)
    await idle(aivora, withFolder.id)
    await idle(aivora, without.id)
    expect(filesIn(chosen)).toEqual([`${PIECE}.md`, `${PIECE}.png`, "mio.txt"])
    const given = aivora.clients.list()[1]?.folder ?? ""
    expect(given).toBe(join(documents, "Aivora", "Luna"))
    expect(filesIn(given)).toHaveLength(2)
  })
})

describe("a folder that fails", () => {
  it("shows a notice, lets the work go on and catches up when it returns", async () => {
    const aivora = launch()
    const client = aivora.clients.save(DRAFT)[0] as Client
    const folder = client.folder as string
    await idle(aivora, client.id)
    const away = join(base, "desconectada")
    renameSync(folder, away)
    const piece = create(aivora, client.id, { media: [image(client.id, "one")] })
    expect(piece.revision).toBe(1)
    await vi.waitFor(async () => {
      expect(await aivora.folders.status(client.id)).toMatchObject({
        notice: expect.stringContaining("No se encuentra la carpeta"),
      })
    }, WAIT)
    expect(existsSync(folder)).toBe(false)
    await expect(aivora.folders.locate(client.id)).rejects.toThrow("No se encuentra")
    renameSync(away, folder)
    await vi.waitFor(() => expect(filesIn(folder)).toHaveLength(2), WAIT)
    await vi.waitFor(async () => {
      expect(await aivora.folders.status(client.id)).not.toHaveProperty("notice")
    }, WAIT)
  })

  it.each([
    ["ENOSPC", "full"],
    ["EROFS", "read_only"],
    ["EACCES", "read_only"],
    ["ENOENT", "missing"],
    ["EIO", "failed"],
  ])("explains %s", (code, problem) => {
    expect(folderError(Object.assign(new Error(code), { code })).problem).toBe(problem)
  })

  it("refuses the private data of Aivora", async () => {
    const aivora = launch()
    const { id } = aivora.clients.save({ ...DRAFT, folder: dir })[0] as Client
    await vi.waitFor(async () => {
      expect(await aivora.folders.status(id)).toMatchObject({
        notice: expect.stringContaining("datos privados"),
      })
    }, WAIT)
    expect(existsSync(join(dir, "Piezas"))).toBe(false)
  })
})

describe("clean names", () => {
  it.each([
    ["CON", "_CON"],
    ["nul.txt", "_nul.txt"],
    ["lpt1 .a", "_lpt1 .a"],
    ["Oferta: 50% / hoy?...", "Oferta 50% hoy"],
    ["../../fuera", "fuera"],
    ["a\u202Eb\u0000c", "a b c"],
    ["  . ", ""],
  ])("turns %j into %j", (text, name) => {
    expect(cleanName(text)).toBe(name)
    expect(cleanName(name)).toBe(name)
  })

  it("cuts a long name without breaking a character", () => {
    expect(cleanName("👩".repeat(30), 41)).toBe("👩".repeat(20))
    expect(cleanName(`${"a".repeat(9)}. b`, 10)).toBe("a".repeat(9))
  })
})

describe("the folder route", () => {
  const headers = { authorization: "Bearer launch", origin: "http://localhost:5173" }

  it("locates the folder of a piece and refuses what it does not know", async () => {
    const aivora = launch()
    const { id, folder = "" } = aivora.clients.save(DRAFT)[0] as Client
    const piece = create(aivora, id, { media: [image(id, "one")] })
    const loose = create(aivora, id, { network: "linkedin", text: "Solo texto" })
    await idle(aivora, id)
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      clientFolders: aivora.folders,
    })
    const ask = async (body: unknown) => {
      const url = `http://127.0.0.1:${server.port}/client-folders`
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) })
      return { status: response.status, body: (await response.json()) as Answered }
    }
    try {
      const home = await ask({ action: "locate", clientId: id, pieceId: piece.id })
      expect(home.body.place.isFile).toBe(false)
      expect(basename(home.body.place.path)).toBe(basename(dirname(PIECE)))
      const text = await ask({ action: "locate", clientId: id, pieceId: loose.id })
      expect(text.body.place).toMatchObject({ isFile: true })
      expect((await ask({ action: "status", clientId: id })).body.status).toMatchObject({ folder })
      expect((await ask({ action: "status", clientId: "nobody" })).status).toBe(404)
      expect((await ask({ action: "fill", clientId: "nobody" })).status).toBe(404)
      expect((await ask({ action: "delete", clientId: id })).status).toBe(400)
      expect((await ask({ action: "locate", clientId: "../x" })).status).toBe(400)
    } finally {
      await server.close()
    }
  })
})
