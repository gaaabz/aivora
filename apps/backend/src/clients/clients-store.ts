import { randomUUID } from "node:crypto"
import { statSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  type Client,
  type ClientDraft,
  type ClientsRefusalCode,
  type MetaPage,
  parseClients,
  parseMetaPage,
} from "@aivora/contracts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"

export const CLIENTS_FILE = "clients.json"

export class ClientsStoreError extends Error {
  readonly code: ClientsRefusalCode

  constructor(code: ClientsRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

function isFolder(path: string): boolean {
  try {
    return isAbsolute(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

export class ClientsStore {
  readonly #dir: string | undefined
  #clients: readonly Client[] | undefined
  #pages: ReadonlyMap<string, MetaPage> = new Map()

  constructor(options: { readonly dir?: string } = {}) {
    this.#dir = options.dir
  }

  list(): readonly Client[] {
    this.#clients ??= this.#load()
    return this.#clients
  }

  metaPageOf(clientId: string): MetaPage | undefined {
    this.list()
    return this.#pages.get(clientId)
  }

  clientsWithPage(pageId: string): readonly Client[] {
    return this.list().filter(({ id }) => this.#pages.get(id)?.pageId === pageId)
  }

  linkMetaPage(clientId: string, page: MetaPage): void {
    const clients = this.list()
    if (!clients.some(({ id }) => id === clientId)) {
      throw new ClientsStoreError("unknown_client", "Este cliente ya no existe.")
    }
    this.#put(clients, new Map([...this.#pages, [clientId, page]]))
  }

  save({ unlinkMetaPage, ...draft }: ClientDraft): readonly Client[] {
    const clients = this.list()
    const previous = clients.find((client) => client.id === draft.id)
    if (draft.id !== undefined && previous === undefined) {
      throw new ClientsStoreError("unknown_client", "Este cliente ya no existe.")
    }
    if (
      draft.folder !== undefined &&
      draft.folder !== previous?.folder &&
      !isFolder(draft.folder)
    ) {
      throw new ClientsStoreError(
        "malformed_request",
        "La carpeta no existe. Escribe la ruta completa de una carpeta.",
      )
    }
    const saved: Client = { ...draft, id: previous?.id ?? randomUUID() }
    const next =
      previous === undefined
        ? [...clients, saved]
        : clients.map((client) => (client === previous ? saved : client))
    const pages = new Map(this.#pages)
    if (unlinkMetaPage === true) pages.delete(saved.id)
    return this.#put(next, pages)
  }

  #put(clients: readonly Client[], pages: ReadonlyMap<string, MetaPage>): readonly Client[] {
    const stored = clients.map(({ metaPageName: _, ...client }) => {
      const metaPage = pages.get(client.id)
      return metaPage === undefined ? client : { ...client, metaPage }
    })
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, CLIENTS_FILE, JSON.stringify({ version: 1, clients: stored }))
    ) {
      throw new ClientsStoreError("clients_failed", "El cliente no se pudo guardar en el disco.")
    }
    this.#pages = pages
    this.#clients = this.#named(clients)
    return this.#clients
  }

  #named(clients: readonly Client[]): readonly Client[] {
    return clients.map(({ metaPageName: _, ...client }) => {
      const page = this.#pages.get(client.id)
      return page === undefined ? client : { ...client, metaPageName: page.name }
    })
  }

  #load(): readonly Client[] {
    if (this.#dir === undefined) return []
    const stored = readRecord(this.#dir, CLIENTS_FILE)
    if (stored === undefined) return []
    const parsed = parseClients(stored.version === 1 ? stored.clients : undefined)
    if (parsed.ok) {
      this.#pages = new Map(
        (stored.clients as readonly { readonly id: string; readonly metaPage?: unknown }[]).flatMap(
          ({ id, metaPage }) => {
            const page = parseMetaPage(metaPage)
            return page === undefined ? [] : [[id, page] as const]
          },
        ),
      )
      return this.#named(parsed.value)
    }
    setRecordAside(this.#dir, CLIENTS_FILE, "not a valid client list")
    return []
  }
}
