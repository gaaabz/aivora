import type { Client } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ClientCardContent } from "../src/chat/client-card/client-card"
import { type ClientCardFolder, clientCardData } from "../src/chat/client-card/client-card-model"
import { ClientFolderField, OpenPieceFolder, offerText } from "../src/clients/client-folder"
import { ClientsProvider } from "../src/clients/clients-context"

const SOL: Client = {
  id: "c-1",
  name: "Sol",
  initials: "S",
  color: "#22C55E",
  brandNotes: "",
  folder: "C:\\clientes\\sol",
}

function render(aivora: unknown, client = SOL): string {
  vi.stubGlobal("aivora", aivora)
  return renderToStaticMarkup(
    createElement(
      ClientsProvider,
      { initialState: { status: "ready", clients: [client] } },
      createElement(ClientFolderField, {
        client,
        value: client.folder ?? "",
        onChange: () => undefined,
      }),
      createElement(OpenPieceFolder, { clientId: client.id, pieceId: "p" }),
    ),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("the folder of a client on the screen", () => {
  it("can be chosen and opened on the computer, from the settings and from the piece", () => {
    const html = render({ openClientFolder: vi.fn() })
    expect(html).toContain("Elegir carpeta…")
    expect(html.match(/Abrir carpeta/g)).toHaveLength(2)
    const { folder: _, ...without } = SOL
    expect(render({ openClientFolder: vi.fn() }, without)).not.toContain("Abrir carpeta")
  })

  it("can only be read from another device", () => {
    const html = render({ openClientFolder: vi.fn(), mediaUrl: vi.fn() })
    expect(html).toMatch(/readonly/i)
    expect(html).toContain("solo se puede elegir y abrir en la PC")
    expect(html).not.toContain("Elegir carpeta…")
    expect(html).not.toContain("Abrir carpeta")
  })

  it("says the space it needs before it writes", () => {
    const offer = { state: "offer", files: 12, bytes: 340 * 1024 * 1024 } as const
    expect(offerText(offer)).toContain("se copiarían 12 archivos y ocuparían 340 MB")
    expect(offerText(offer)).toContain("una carpeta nueva en Documentos")
    expect(offerText({ ...offer, files: 0, bytes: 0 })).toContain("Todavía no hay nada que copiar")
  })

  it("shows the folder, the offer and the notice in the client card", () => {
    const card = (folder?: ClientCardFolder) =>
      renderToStaticMarkup(
        createElement(ClientCardContent, {
          data: clientCardData({
            client: SOL,
            pieces: [],
            tasks: [],
            routines: [],
            proposals: 0,
            lessons: 0,
            folder,
            now: 0,
          }),
          density: "full",
          today: "2026-12-30",
          onOpenClient: () => undefined,
          onOpenPiece: () => undefined,
          onOpenTask: () => undefined,
        }),
      )
    expect(card()).not.toContain("carpeta")
    expect(card({ canOpen: true, offered: false, notice: undefined })).toContain("Abrir carpeta")
    expect(card({ canOpen: false, offered: true, notice: undefined })).toContain(
      "Llenar su carpeta",
    )
    expect(card({ canOpen: true, offered: false, notice: "Disco lleno" })).toContain("Disco lleno")
  })
})
