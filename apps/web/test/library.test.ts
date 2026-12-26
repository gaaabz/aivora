import type {
  ImportedFile,
  LotesOutcome,
  PersonLoteCommand,
  Piece,
  PieceMedia,
  PieceMediaFile,
} from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ALL_CLIENTS } from "../src/clients/client-choice"
import { ClientsProvider } from "../src/clients/clients-context"
import { LibraryDetail, type LibraryDetailProps } from "../src/graficas/library-detail"
import {
  durationLabel,
  filterItems,
  itemTitle,
  type LibraryItem,
  libraryItems,
  originThreadId,
  piecesFor,
  placeInPiece,
} from "../src/graficas/library-model"
import { AppLayout } from "../src/layout/app-layout"
import { ViewProvider } from "../src/layout/view-context"
import { LotesProvider } from "../src/lotes/lotes-context"
import type { LotesState } from "../src/lotes/lotes-store"
import { CLIENTS } from "./clients-fixture"
import { piece, renderCalendar } from "./lotes-fixture"

const OLD: PieceMediaFile = {
  id: "old",
  type: "image",
  mime: "image/png",
  width: 1080,
  height: 1350,
}
const IMAGE: PieceMedia = { ...OLD, id: "new", versions: [OLD] }
const VIDEO: PieceMedia = {
  id: "clip",
  type: "video",
  mime: "video/mp4",
  width: 1080,
  height: 1920,
  durationMs: 65_000,
}
const SOURCE = piece({ id: "source", media: [IMAGE] })
const REUSED = piece({ id: "reused", loteId: "l2", media: [{ ...OLD, loteId: "l1" }] })
const CLIP = piece({ id: "clip", clientId: "gd", loteId: "l3", format: "video", media: [VIDEO] })
const PHOTO: ImportedFile = {
  clientId: "ca",
  name: "fachada.jpg",
  file: { ...OLD, id: "photo", width: 2560, height: 1920 },
}
const LOTES = [
  { id: "l1", clientId: "ca", threadId: "main" },
  { id: "l2", clientId: "ca", threadId: "other" },
]

function itemOf(id: string, pieces: readonly Piece[] = [SOURCE, REUSED, CLIP]): LibraryItem {
  const item = libraryItems(pieces).find(({ file }) => file.id === id)
  if (item === undefined) throw new Error("missing item")
  return item
}

function renderLibrary(state: LotesState): string {
  const layout = createElement(ViewProvider, { initialView: "graficas" }, createElement(AppLayout))
  return renderToStaticMarkup(
    createElement(
      ClientsProvider,
      { initialState: { status: "ready", clients: CLIENTS } },
      createElement(LotesProvider, { initialState: state }, layout),
    ),
  )
}

function renderDetail(props: Partial<LibraryDetailProps> = {}): string {
  return renderToStaticMarkup(
    createElement(LibraryDetail, {
      item: itemOf("old"),
      clientName: "Café Andino",
      pieces: [SOURCE, REUSED],
      threadId: "main",
      threads: undefined,
      onChange: async () => ({ ok: true as const, lotes: [], pieces: [] }),
      onRemove: async () => ({ ok: true as const, files: [] }),
      onOpenPiece: () => undefined,
      onOpenConversation: () => undefined,
      ...props,
    }),
  )
}

describe("the library items", () => {
  it("lists every file once, newest piece first, with all its pieces", () => {
    const items = libraryItems([SOURCE, REUSED, CLIP])
    expect(items.map(({ file }) => file.id)).toEqual(["clip", "old", "new"])
    expect(itemOf("old").uses.map(({ piece: used, current }) => [used.id, current])).toEqual([
      ["reused", true],
      ["source", false],
    ])
  })

  it("puts the imported files first and joins them with their pieces", () => {
    const used = { ...PHOTO, file: OLD }
    const items = libraryItems([SOURCE, REUSED], [used, PHOTO])
    expect(items.map(({ file }) => file.id)).toEqual(["photo", "old", "new"])
    expect(items.map(itemTitle)[0]).toBe("fachada.jpg")
    expect(items[1]?.imported).toBe(used)
    expect(items[1]?.uses).toHaveLength(2)
    expect(originThreadId(items[0] as LibraryItem, LOTES)).toBeUndefined()
  })

  it("finds the conversation that created a reused file", () => {
    expect(originThreadId(itemOf("old"), LOTES)).toBe("main")
    expect(originThreadId(itemOf("clip"), LOTES)).toBeUndefined()
  })

  it("filters by client and by type", () => {
    const items = libraryItems([SOURCE, REUSED, CLIP])
    const ids = (filter: string, type: "all" | "image" | "video") =>
      filterItems(items, filter, type).map(({ file }) => file.id)
    expect(ids(ALL_CLIENTS, "video")).toEqual(["clip"])
    expect(ids("ca", "all")).toEqual(["old", "new"])
    expect(ids("ca", "video")).toEqual([])
  })

  it("shows the audios of the client apart from the videos", () => {
    const song: ImportedFile = {
      clientId: "ca",
      name: "tema.mp3",
      file: { id: "song", type: "audio", mime: "audio/mp4", durationMs: 6000 },
    }
    const items = libraryItems([CLIP], [song])
    expect(filterItems(items, ALL_CLIENTS, "audio").map(({ file }) => file.id)).toEqual(["song"])
    expect(filterItems(items, ALL_CLIENTS, "video").map(({ file }) => file.id)).toEqual(["clip"])
    const html = renderDetail({ item: items[0] as LibraryItem })
    expect(html).toContain("Cargando audio…")
    expect(html).not.toContain("Usar en otra pieza")
  })

  it("writes the duration of a video", () => {
    expect(durationLabel(65_000)).toBe("1:05")
  })
})

describe("using a file in another piece", () => {
  it("offers only open pieces of the same client that take the file", () => {
    const pieces = [
      piece({ id: "ok", status: "scheduled" }),
      piece({ id: "foreign", clientId: "gd" }),
      piece({ id: "published", status: "published" }),
      piece({ id: "story", format: "story" }),
      piece({ id: "video", format: "video" }),
      piece({ id: "has-it", media: [OLD] }),
    ]
    expect(piecesFor(itemOf("old"), pieces).map(({ id }) => id)).toEqual(["ok"])
  })

  it("replaces the file of a post, adds to a carousel and brings back a version", async () => {
    const commands: PersonLoteCommand[] = []
    const change = async (command: PersonLoteCommand): Promise<LotesOutcome> => {
      commands.push(command)
      return { ok: true, lotes: [], pieces: [] }
    }
    const other = { ...OLD, id: "other" }
    await placeInPiece(change, piece({ revision: 3 }), OLD)
    await placeInPiece(change, piece({ media: [other] }), OLD)
    await placeInPiece(change, piece({ format: "carousel", media: [other] }), OLD)
    await placeInPiece(change, SOURCE, OLD)
    const { versions: _versions, ...current } = IMAGE
    expect(commands).toMatchObject([
      { kind: "edit", revision: 3, content: { media: [OLD] } },
      { content: { media: [{ ...OLD, versions: [other] }] } },
      { content: { media: [other, OLD] } },
      { content: { media: [{ ...OLD, versions: [current] }] } },
    ])
  })

  it("returns the reason of a refusal", async () => {
    const refusal = { code: "unknown_media" as const, message: "No es de este cliente." }
    expect(await placeInPiece(async () => ({ ok: false, refusal }), piece(), OLD)).toBe(
      refusal.message,
    )
  })
})

describe("the Gráficas view", () => {
  it("shows the files with their client and type", () => {
    const html = renderLibrary({ status: "ready", lotes: LOTES, pieces: [SOURCE, CLIP] })
    expect(html.match(/data-slot-name="library-item"/g)).toHaveLength(3)
    expect(html).toContain("Imagen · Café Andino (prueba QA)")
    expect(html).toContain("Vídeo · 1:05 · Gota Dulce")
    expect(html).not.toContain('data-slot-name="library-empty"')
  })

  it("explains an empty library, a loading one and a failed one", () => {
    const empty = renderLibrary({ status: "ready", lotes: [], pieces: [piece()] })
    expect(empty).toContain("Todavía no hay gráficas")
    const loading = renderLibrary({ status: "loading", lotes: [], pieces: [] })
    expect(loading).toContain("Cargando lotes…")
    expect(loading).not.toContain("Todavía no hay gráficas")
    const failed = renderLibrary({ status: "error", error: "Falló.", lotes: [], pieces: [SOURCE] })
    expect(failed).toContain("Reintentar")
    expect(failed).toContain('data-slot-name="library-item"')
  })

  it("offers to add files and to delete an imported one", () => {
    expect(renderLibrary({ status: "ready", lotes: [], pieces: [] })).toContain("library-add")
    const [item] = libraryItems([], [PHOTO])
    const html = renderDetail({ item: item as LibraryItem })
    expect(html).toContain("Importada · Café Andino · 2560 × 1920")
    expect(html).toContain("Puede estar dentro de un diseño.")
    expect(html).toContain("Borrar de la biblioteca")
    expect(html).not.toContain("Conversación donde se creó")
    expect(renderDetail()).not.toContain("Borrar de la biblioteca")
  })

  it("shows the page and the address of a picture from the internet", () => {
    const web = { image: "https://sol.test/pan.png", page: "https://sol.test/" }
    const [item] = libraryItems([], [{ ...PHOTO, web }])
    const html = renderDetail({ item: item as LibraryItem })
    expect(html).toContain("De internet · Café Andino")
    expect(html).toContain('href="https://sol.test/"')
    expect(html).toContain('href="https://sol.test/pan.png"')
    expect(html).toContain("confirma el permiso de uso")
  })

  it("links a file to its pieces and its conversation", () => {
    const html = renderDetail()
    expect(html).toContain("Versión anterior")
    expect(html).toContain("Abrir la conversación")
    expect(renderDetail({ threads: [] })).toContain("La conversación ya no está disponible.")
    expect(renderDetail({ threadId: undefined })).toContain("no viene de una conversación")
  })

  it("opens a piece in Contenido on its month", () => {
    const html = renderCalendar({ initialSelectedId: "new-year" })
    expect(html).toContain("Enero 2027")
  })
})
