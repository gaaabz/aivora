import type { Client, ClientsBridge, ClientsOutcome } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ClientForm, submitClient } from "../src/clients/client-dialog"
import { ClientsProvider, createdClient } from "../src/clients/clients-context"
import { FIRST_CLIENT_LABEL } from "../src/clients/clients-notice"
import {
  type ClientsState,
  createClientsStore,
  initialsOf,
  NO_CLIENTS_BRIDGE_MESSAGE,
  readClientsBridge,
} from "../src/clients/clients-store"
import { ClientsPane } from "../src/settings/panes/clients-pane"

const SOL: Client = {
  id: "c-1",
  name: "Panadería Sol",
  initials: "PS",
  color: "#22C55E",
  brandNotes: "Cercano y sin tecnicismos",
  folder: "C:\\clientes\\sol",
  facebookAccount: "Panadería Sol Lima",
  instagramAccount: "@panaderiasol",
}
const LUNA: Client = {
  id: "c-2",
  name: "Luna",
  initials: "L",
  color: "#3B82F6",
  brandNotes: "",
}

function render(component: typeof ClientsPane, initialState: ClientsState): string {
  return renderToStaticMarkup(
    createElement(ClientsProvider, { initialState }, createElement(component)),
  )
}

describe("the client list of Ajustes", () => {
  it("offers to edit each client", () => {
    const html = render(ClientsPane, { status: "ready", clients: [SOL, LUNA] })
    expect(html).toContain('aria-label="Editar Panadería Sol"')
    expect(html).toContain('aria-label="Editar Luna"')
    expect(html).toContain(">PS<")
    expect(html).toContain("#22C55E24")
    expect(html).not.toContain(FIRST_CLIENT_LABEL)
  })

  it("offers to create the first client", () => {
    expect(render(ClientsPane, { status: "ready", clients: [] })).toContain(FIRST_CLIENT_LABEL)
  })

  it("shows the folder of each client in Ajustes and keeps the add button", () => {
    const html = render(ClientsPane, { status: "ready", clients: [SOL, LUNA] })
    expect(html).toContain("C:\\clientes\\sol")
    expect(html).toContain("Sin carpeta")
    expect(html).toContain("Añadir cliente")
    expect(html).not.toMatch(/(src|href)="https?:/)
  })
})

describe("createdClient", () => {
  it("finds the client a save added, even with a repeated name", () => {
    const twin = { ...LUNA, id: "c-3" }
    expect(createdClient([SOL, LUNA], [SOL, LUNA, twin], "Luna")).toBe(twin)
    expect(createdClient([], [SOL, LUNA], "Luna")).toBe(LUNA)
    expect(createdClient([SOL], [SOL], "Sol")).toBeUndefined()
  })
})

describe("ClientForm", () => {
  it("fills the form with the client being edited", () => {
    const html = renderToStaticMarkup(
      createElement(ClientForm, { client: SOL, onSave: vi.fn(), onClose: vi.fn() }),
    )
    const { id: _id, ...fields } = SOL
    for (const value of Object.values(fields)) {
      expect(html).toContain(value)
    }
  })

  it("shows the linked page and lets the person change or remove it", () => {
    const form = (client: Client) =>
      renderToStaticMarkup(createElement(ClientForm, { client, onSave: vi.fn(), onClose: vi.fn() }))
    const html = form({ ...SOL, metaPageName: "Sol Lima Centro" })
    expect(html).toContain("Página de Meta vinculada")
    expect(html).toContain('value="Sol Lima Centro"')
    expect(html).toContain("Cambiar o quitar")
    expect(form(SOL)).not.toContain("Cambiar o quitar")
  })

  it("sends a clean draft and refuses an invalid one before saving", async () => {
    const onSave = vi.fn(async () => undefined)
    const draft = { name: " Sol ", initials: "S", color: "#22C55E", brandNotes: "", folder: " " }
    await expect(submitClient(draft, onSave)).resolves.toBeUndefined()
    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      name: "Sol",
      initials: "S",
      color: "#22C55E",
      brandNotes: "",
    })
    await expect(submitClient({ ...draft, name: " " }, onSave)).resolves.toBe(
      "El nombre es obligatorio.",
    )
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it("derives initials that keep accents", () => {
    expect(initialsOf("Álvaro ñandú café")).toBe("ÁÑ")
    expect(initialsOf("  ")).toBe("")
  })
})

describe("the clients store", () => {
  function bridgeWith(answer: () => Promise<ClientsOutcome>): ClientsBridge {
    return { listClients: answer, saveClient: answer }
  }

  it("loads the list and replaces it with what a save answers", async () => {
    const store = createClientsStore({
      listClients: async () => ({ ok: true, clients: [SOL] }),
      saveClient: async () => ({ ok: true, clients: [SOL, LUNA] }),
    })
    await store.load()
    expect(store.getSnapshot()).toEqual({ status: "ready", clients: [SOL] })
    await expect(store.save(LUNA)).resolves.toBeUndefined()
    expect(store.getSnapshot().clients).toEqual([SOL, LUNA])
  })

  it("keeps the list and answers the reason when a save fails", async () => {
    const refused = bridgeWith(async () => ({
      ok: false,
      refusal: { code: "malformed_request", message: "La carpeta no existe." },
    }))
    const store = createClientsStore(refused, { status: "ready", clients: [SOL] })
    await expect(store.save(LUNA)).resolves.toBe("La carpeta no existe.")
    expect(store.getSnapshot()).toEqual({ status: "ready", clients: [SOL] })
    await store.load()
    expect(store.getSnapshot()).toMatchObject({ status: "error", clients: [SOL] })
  })

  it("survives a bridge that rejects and a window without one", async () => {
    const broken = createClientsStore(bridgeWith(() => Promise.reject(new Error("roto"))))
    await expect(broken.save(LUNA)).resolves.toBe("roto")
    const store = createClientsStore(readClientsBridge({}))
    await store.load()
    expect(store.getSnapshot()).toMatchObject({
      status: "error",
      error: NO_CLIENTS_BRIDGE_MESSAGE,
    })
  })
})
