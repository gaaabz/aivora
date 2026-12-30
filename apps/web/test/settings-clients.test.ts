import type { Client, ClientsBridge, ClientsOutcome } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { NewClientForm, submitClient } from "../src/clients/client-dialog"
import {
  type ClientWork,
  discardClient,
  discardLessons,
  draftOf,
  editClient,
  editLesson,
  settleClient,
  useClientWork,
} from "../src/clients/client-drafts"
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
import type { ClientSectionId } from "../src/settings/settings-nav"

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
    createElement(
      ClientsProvider,
      { initialState },
      createElement(component, { client: null, onClient: () => undefined }),
    ),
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

describe("the configuration of a client", () => {
  const page = (client: Client, section: ClientSectionId) =>
    renderToStaticMarkup(
      createElement(
        ClientsProvider,
        { initialState: { status: "ready", clients: [client, LUNA] } },
        createElement(ClientsPane, {
          client: { clientId: client.id, section },
          onClient: () => undefined,
        }),
      ),
    )

  afterEach(() => {
    for (const id of [SOL.id, LUNA.id]) {
      discardClient(id)
      discardLessons(id)
    }
  })

  it("fills each section with the client", () => {
    for (const value of [SOL.name, SOL.initials, SOL.color, SOL.folder]) {
      expect(page(SOL, "general")).toContain(value)
    }
    expect(page(SOL, "brand")).toContain(SOL.brandNotes)
    expect(page(SOL, "brand")).toContain('aria-label="Marca de Panadería Sol"')
    expect(page(SOL, "accounts")).toContain(SOL.facebookAccount)
    expect(page(SOL, "accounts")).toContain(SOL.instagramAccount)
    expect(page(SOL, "general")).not.toContain("Cambios sin guardar")
  })

  it("shows the linked page and lets the person change or remove it", () => {
    const linked = { ...SOL, metaPageName: "Sol Lima Centro" }
    const html = page(linked, "accounts")
    expect(html).toContain("Página de Meta vinculada")
    expect(html).toContain('value="Sol Lima Centro"')
    expect(html).toContain("Cambiar o quitar")
    expect(page(SOL, "accounts")).not.toContain("Cambiar o quitar")
    editClient(linked, { unlinkMetaPage: true })
    expect(page(linked, "accounts")).not.toContain("Cambiar o quitar")
    expect(page(linked, "accounts")).toContain("Al guardar se quita la página vinculada")
  })

  it("keeps the unsaved changes in another section, another client and after closing", () => {
    editClient(SOL, { brandNotes: "Más formal" })
    const general = page(SOL, "general")
    expect(general).toContain("Cambios sin guardar")
    expect(general.match(/a medio editar/g)).toHaveLength(1)
    expect(page(LUNA, "general")).not.toContain("Cambios sin guardar")
    expect(render(ClientsPane, { status: "ready", clients: [SOL, LUNA] })).toContain(
      "A medio editar",
    )
    expect(page(SOL, "brand")).toContain("Más formal")
    discardClient(SOL.id)
    expect(page(SOL, "brand")).toContain(SOL.brandNotes)
    expect(page(SOL, "brand")).not.toContain("Cambios sin guardar")
  })

  it("marks the memory while a lesson is being edited", () => {
    editLesson(SOL.id, 4, { id: 4, revision: 1, title: "Tono", text: "Formal" })
    const html = page(SOL, "general")
    expect(html).toContain("a medio editar")
    expect(html).not.toContain("Cambios sin guardar")
  })
})

function Probe({ onWork }: { readonly onWork: (work: ClientWork) => void }) {
  onWork(useClientWork(SOL.id))
  return null
}

describe("the unsaved changes of a client", () => {
  const work = () => {
    let seen: ClientWork | undefined
    const onWork = (current: ClientWork) => {
      seen = current
    }
    renderToStaticMarkup(createElement(Probe, { onWork }))
    return seen
  }

  afterEach(() => discardClient(SOL.id))

  it("forget a field that returns to its saved value", () => {
    editClient(SOL, { name: "Otra", folder: "" })
    editClient(SOL, { name: SOL.name })
    expect(work()?.edits).toEqual({ folder: "" })
  })

  it("keep what was written while the save was running", () => {
    editClient(SOL, { name: "Sol", brandNotes: "Uno" })
    const sent = work()?.edits ?? {}
    editClient(SOL, { brandNotes: "Dos" })
    settleClient(SOL.id, sent)
    expect(work()?.edits).toEqual({ brandNotes: "Dos" })
  })

  it("are saved over the current client", () => {
    expect(draftOf({ ...SOL, metaPageName: "Sol Centro" }, { name: "Sol" })).toMatchObject({
      id: SOL.id,
      name: "Sol",
      facebookAccount: "Sol Centro",
      brandNotes: SOL.brandNotes,
    })
  })
})

describe("a new client", () => {
  it("asks only for the name, the initials and the color", () => {
    const html = renderToStaticMarkup(
      createElement(NewClientForm, { onSave: vi.fn(), onClose: vi.fn() }),
    )
    for (const label of ["Nombre", "Iniciales", "Color"]) expect(html).toContain(label)
    for (const label of ["Notas de marca", "Carpeta", "Instagram"]) {
      expect(html).not.toContain(label)
    }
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
