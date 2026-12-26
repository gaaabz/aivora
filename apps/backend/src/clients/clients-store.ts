import { randomUUID } from "node:crypto"
import { statSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  type Client,
  type ClientDraft,
  type ClientsRefusalCode,
  parseClients,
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

  constructor(options: { readonly dir?: string } = {}) {
    this.#dir = options.dir
  }

  list(): readonly Client[] {
    this.#clients ??= this.#load()
    return this.#clients
  }

  save(draft: ClientDraft): readonly Client[] {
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
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, CLIENTS_FILE, JSON.stringify({ version: 1, clients: next }))
    ) {
      throw new ClientsStoreError("clients_failed", "El cliente no se pudo guardar en el disco.")
    }
    this.#clients = next
    return next
  }

  #load(): readonly Client[] {
    if (this.#dir === undefined) return []
    const stored = readRecord(this.#dir, CLIENTS_FILE)
    if (stored === undefined) return []
    const parsed = parseClients(stored.version === 1 ? stored.clients : undefined)
    if (parsed.ok) return parsed.value
    setRecordAside(this.#dir, CLIENTS_FILE, "not a valid client list")
    return []
  }
}
