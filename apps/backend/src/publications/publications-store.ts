import {
  type Publication,
  type PublicationsRefusalCode,
  parsePublications,
} from "@aivora/contracts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"

export const PUBLICATIONS_FILE = "publications.json"

export class PublicationsError extends Error {
  readonly code: PublicationsRefusalCode

  constructor(code: PublicationsRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

export class PublicationsStore {
  readonly #dir: string | undefined
  #publications: readonly Publication[] | undefined

  constructor({ dir }: { readonly dir?: string }) {
    this.#dir = dir
  }

  list(): readonly Publication[] {
    this.#publications ??= this.#load()
    return this.#publications
  }

  put(publication: Publication): void {
    const others = this.list().filter(({ id }) => id !== publication.id)
    const next = [...others, publication]
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, PUBLICATIONS_FILE, JSON.stringify({ version: 1, publications: next }))
    ) {
      throw new PublicationsError(
        "publications_failed",
        "La publicación no se pudo guardar en el disco.",
      )
    }
    this.#publications = next
  }

  #load(): readonly Publication[] {
    if (this.#dir === undefined) return []
    const stored = readRecord(this.#dir, PUBLICATIONS_FILE)
    if (stored === undefined) return []
    const parsed = parsePublications(stored.version === 1 ? stored.publications : undefined)
    if (parsed.ok) return parsed.value
    setRecordAside(this.#dir, PUBLICATIONS_FILE, "not a valid publication list")
    return []
  }
}
