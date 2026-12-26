import { randomUUID } from "node:crypto"
import { readFileSync, rmSync } from "node:fs"
import { basename, join } from "node:path"
import {
  BRAND_KINDS,
  BRAND_LIMITS,
  type BrandAction,
  type BrandCommand,
  type BrandDraft,
  type BrandFont,
  type BrandItem,
  type BrandPost,
  type BrandProposal,
  type BrandRefusalCode,
  type BrandSheet,
  type BrandValue,
  isClientId,
  isMediaId,
  mediaName,
  mediaPath,
  type PostOutcome,
  parseBrandFonts,
  parseBrandItems,
  parseBrandProposals,
  parseBrandValue,
  parseDoubts,
} from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"
import { DESIGN_FONTS } from "../designs/design-renderer.ts"
import { isRecord, writeStored } from "../stored-file.ts"
import { colorDistance, SAME_COLOR } from "./color.ts"
import { type FontFormat, readFontFile } from "./font-file.ts"

const BRAND_FILE = "brand.json"
const MAX_REJECTED = 60
const FORMATS: readonly FontFormat[] = ["ttf", "otf", "woff2"]

export class BrandError extends Error {
  readonly code: BrandRefusalCode

  constructor(code: BrandRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface OwnFont extends BrandFont {
  readonly format: FontFormat
}

export interface FontResource {
  readonly family: string
  readonly weight: string
  readonly style: string
  readonly file: string
  readonly format: FontFormat
}

export interface BrandChange {
  readonly draft: BrandDraft
  readonly replaces?: string
}

export interface BrandChangeResult {
  readonly id?: string
  readonly refusal?: string
}

interface Version {
  readonly at: string
  readonly items: readonly BrandItem[]
}

interface Stored {
  readonly revision: number
  readonly items: readonly BrandItem[]
  readonly proposals: readonly BrandProposal[]
  readonly doubts: readonly string[]
  readonly rejected: readonly BrandValue[]
  readonly fonts: readonly OwnFont[]
  readonly versions: readonly Version[]
}

const EMPTY: Stored = {
  revision: 0,
  items: [],
  proposals: [],
  doubts: [],
  rejected: [],
  fonts: [],
  versions: [],
}

const BUNDLED: readonly BrandFont[] = DESIGN_FONTS.map(({ file, family, weight, style }) => ({
  id: basename(file),
  name: basename(file),
  family,
  weight,
  style: style === "italic" ? "italic" : "normal",
  own: false,
}))

function sameText(one: string, other: string): boolean {
  return one.trim().toLowerCase() === other.trim().toLowerCase()
}

export function sameSubject(one: BrandValue, other: BrandValue): boolean {
  if (one.kind !== other.kind) return false
  if (one.kind === "essence") return true
  if (one.kind === "color" && other.kind === "color") {
    return colorDistance(one.hex, other.hex) <= SAME_COLOR
  }
  if (one.kind === "font" && other.kind === "font") return one.role === other.role
  if (
    (one.kind === "logo" || one.kind === "reference") &&
    (other.kind === "logo" || other.kind === "reference")
  ) {
    return one.imageId === other.imageId
  }
  return sameText(one.text, other.text)
}

function sameValue(one: BrandValue, other: BrandValue): boolean {
  return JSON.stringify(one) === JSON.stringify(other)
}

function withKnownLink(value: BrandValue, items: readonly BrandItem[]): BrandValue {
  if (value.kind !== "reference") return value
  const known = items.find((item) => sameSubject(item.value, value))?.value
  return known?.kind === "reference" && known.network === value.network && known.link !== undefined
    ? { ...value, link: known.link }
    : value
}

function parseStored(input: Record<string, unknown>): Stored | undefined {
  if (input.version !== 1 || typeof input.revision !== "number") return undefined
  const items = parseBrandItems(input.items)
  const proposals = parseBrandProposals(input.proposals)
  const doubts = parseDoubts(input.doubts)
  if (items === undefined || proposals === undefined || doubts === undefined) return undefined
  const { rejected, fonts, versions } = input
  if (!Array.isArray(rejected) || !Array.isArray(fonts) || !Array.isArray(versions)) {
    return undefined
  }
  const letters = fonts.flatMap((font): OwnFont[] => {
    const [parsed] = parseBrandFonts([font]) ?? []
    const format = FORMATS.find((candidate) => isRecord(font) && candidate === font.format)
    return parsed === undefined || format === undefined || !isMediaId(parsed.id)
      ? []
      : [{ ...parsed, format }]
  })
  const past = versions.map((version) => ({
    at: isRecord(version) && typeof version.at === "string" ? version.at : "",
    items: parseBrandItems(isRecord(version) ? version.items : undefined) ?? [],
  }))
  return {
    revision: input.revision,
    items,
    proposals,
    doubts,
    rejected: rejected.map(parseBrandValue).flatMap((one) => (one.ok ? [one.value] : [])),
    fonts: letters,
    versions: past.filter(({ at }) => at !== ""),
  }
}

export class BrandStore {
  readonly #dir: string | undefined
  readonly #clients: Pick<ClientsStore, "list">

  constructor(options: { readonly dir?: string; readonly clients: Pick<ClientsStore, "list"> }) {
    this.#dir = options.dir
    this.#clients = options.clients
  }

  sheet(clientId: string): BrandSheet {
    this.#requireClient(clientId)
    const { revision, items, proposals, doubts, fonts, versions } = this.#read(clientId)
    const own = new Set(fonts.map(({ family }) => family.toLowerCase()))
    return {
      clientId,
      revision,
      items,
      proposals,
      doubts,
      fonts: [
        ...fonts.map(({ format: _format, ...font }) => font),
        ...BUNDLED.filter(({ family }) => !own.has(family.toLowerCase())),
      ],
      versions: versions.map(({ at, items: past }) => ({ at, count: past.length })),
    }
  }

  rejected(clientId: string): readonly BrandValue[] {
    return this.#read(clientId).rejected
  }

  uses(clientId: string, imageId: string): boolean {
    const { items, proposals } = this.#read(clientId)
    return [
      ...items,
      ...proposals.flatMap(({ draft }) => (draft === undefined ? [] : [draft])),
    ].some(
      ({ value, evidence }) =>
        evidence.images.includes(imageId) || ("imageId" in value && value.imageId === imageId),
    )
  }

  ownFonts(clientId: string): readonly (FontResource & { readonly id: string })[] {
    const root = this.#folder(clientId)
    return this.#read(clientId).fonts.map(({ id, family, weight, style, format }) => ({
      id,
      family,
      weight,
      style,
      format,
      file: join(root, `${id}.${format}`),
    }))
  }

  propose(
    clientId: string,
    changes: readonly BrandChange[],
    removals: readonly string[],
    doubts: readonly string[],
  ): readonly BrandChangeResult[] {
    this.#requireClient(clientId)
    const stored = this.#read(clientId)
    let proposals = [...stored.proposals]
    const results = changes.map(({ draft: sent, replaces }): BrandChangeResult => {
      const draft = { ...sent, value: withKnownLink(sent.value, stored.items) }
      const { value, evidence } = draft
      const pending = proposals.find(
        ({ id, draft: waiting }) =>
          id === replaces ||
          (replaces === undefined && waiting !== undefined && sameSubject(waiting.value, value)),
      )
      const target = stored.items.find(({ id }) => id === (pending?.target ?? replaces))
      if (replaces !== undefined && pending === undefined && target === undefined) {
        return { refusal: "No existe ningún dato con ese identificador en replaces." }
      }
      if (target !== undefined && target.value.kind !== value.kind) {
        return { refusal: "El dato que quieres cambiar es de otro tipo." }
      }
      const twin = stored.items.find(
        (item) => item.id !== target?.id && sameSubject(item.value, value),
      )
      if (twin !== undefined) {
        return {
          refusal: sameValue(twin.value, value)
            ? "Ya está confirmado en la ficha."
            : `Ya hay un dato confirmado para esto. Para cambiarlo envía replaces: ${twin.id}.`,
        }
      }
      if (target !== undefined && sameValue(target.value, value)) {
        return { refusal: "Es igual que el dato confirmado." }
      }
      if (!evidence.person && stored.rejected.some((past) => sameSubject(past, value))) {
        return { refusal: "La persona ya lo descartó. No insistas salvo que lo pida." }
      }
      const { max } = BRAND_KINDS[value.kind]
      const added = proposals.filter(
        (one) => one.target === undefined && one.draft?.value.kind === value.kind,
      ).length
      const kept = stored.items.filter((item) => item.value.kind === value.kind).length
      if (target === undefined && pending === undefined && added + kept >= max) {
        return { refusal: `Ya hay ${max} datos de este tipo. Quédate con los más importantes.` }
      }
      const proposal: BrandProposal = {
        id: pending?.id ?? randomUUID(),
        ...(target === undefined ? {} : { target: target.id }),
        draft,
      }
      proposals = [
        ...proposals.filter(
          (one) =>
            one.id !== proposal.id && (target === undefined || one.target !== proposal.target),
        ),
        proposal,
      ]
      return { id: proposal.id }
    })
    for (const id of removals) {
      const waiting = proposals.length
      proposals = proposals.filter((one) => one.id !== id)
      if (proposals.length !== waiting || !stored.items.some((item) => item.id === id)) continue
      proposals = [
        ...proposals.filter(({ target }) => target !== id),
        { id: randomUUID(), target: id },
      ]
    }
    this.#write(clientId, {
      ...stored,
      proposals,
      doubts: [...new Set([...doubts, ...(proposals.length === 0 ? [] : stored.doubts)])].slice(
        0,
        BRAND_LIMITS.doubts,
      ),
    })
    return results
  }

  apply({ clientId, revision, action }: BrandCommand): BrandSheet {
    this.#requireClient(clientId)
    const stored = this.#read(clientId)
    if (stored.revision !== revision) {
      throw new BrandError(
        "stale_revision",
        "La marca cambió mientras la mirabas. Revísala y vuelve a intentarlo.",
      )
    }
    const next = this.#change(stored, action)
    const kept =
      next.items === stored.items || stored.items.length === 0
        ? stored.versions
        : [...stored.versions, { at: new Date().toISOString(), items: stored.items }]
    this.#write(clientId, {
      ...next,
      doubts: next.proposals.length === 0 ? [] : next.doubts,
      versions: kept.slice(-BRAND_LIMITS.versions),
    })
    if (action.kind === "remove_font") {
      const font = stored.fonts.find(({ id }) => id === action.id)
      if (font !== undefined) {
        rmSync(join(this.#folder(clientId), `${font.id}.${font.format}`), { force: true })
      }
    }
    return this.sheet(clientId)
  }

  completePost(
    { clientId, value: post }: Pick<BrandPost, "clientId" | "value">,
    image: Buffer,
  ): Exclude<PostOutcome, "saved"> | undefined {
    this.#requireClient(clientId)
    const stored = this.#read(clientId)
    const { text, link, network, source } = post
    for (const item of stored.items) {
      const { value } = item
      if (value.kind !== "reference" || value.network !== network) continue
      const same =
        link !== undefined && value.link !== undefined
          ? link === value.link
          : (text !== "" && text === value.text) || this.#hasImage(clientId, value.imageId, image)
      if (!same) continue
      const longer =
        text.length > value.text.length && text.startsWith(value.text.replace(/…$/, ""))
      const linked = link !== undefined && value.link === undefined
      const inspired = source === "inspiration" && value.source === "own"
      if (!longer && !linked && !inspired) return "repeated"
      const completed: BrandItem = {
        ...item,
        value: {
          ...value,
          ...(longer ? { text } : {}),
          ...(linked ? { link } : {}),
          ...(inspired ? { source } : {}),
        },
      }
      this.#write(clientId, {
        ...stored,
        items: stored.items.map((one) => (one === item ? completed : one)),
      })
      return "completed"
    }
    const { max } = BRAND_KINDS.reference
    if (stored.items.filter(({ value }) => value.kind === "reference").length >= max) {
      throw new BrandError(
        "too_many",
        `La marca ya tiene ${max} publicaciones, el máximo. Quita alguna para guardar otra.`,
      )
    }
    return undefined
  }

  addPost(
    post: Pick<BrandPost, "clientId" | "value">,
    image: Buffer,
    imageId: string,
  ): PostOutcome {
    const known = this.completePost(post, image)
    if (known !== undefined) return known
    const stored = this.#read(post.clientId)
    const value = { ...post.value, imageId }
    const added = { id: randomUUID(), value, evidence: { images: [imageId], person: false } }
    this.#write(post.clientId, { ...stored, items: [...stored.items, added] })
    return "saved"
  }

  addFont(clientId: string, name: string, data: Buffer): BrandSheet {
    this.#requireClient(clientId)
    const parsed = readFontFile(data)
    if (parsed === undefined) {
      throw new BrandError(
        "invalid_font",
        "No es un archivo de letra válido. Usa TTF, OTF o WOFF2, sin dañar y de una sola letra.",
      )
    }
    const stored = this.#read(clientId)
    const { family, weight, style } = parsed
    const same = stored.fonts.find(
      (font) => font.family === family && font.weight === weight && font.style === style,
    )
    if (same === undefined && stored.fonts.length >= BRAND_LIMITS.fonts) {
      throw new BrandError("too_many", `Cada cliente admite ${BRAND_LIMITS.fonts} letras.`)
    }
    const font: OwnFont = { ...parsed, id: randomUUID(), name: mediaName(name), own: true }
    const file = join(this.#folder(clientId), `${font.id}.${font.format}`)
    if (!writeStored(file, data)) throw this.#notSaved()
    try {
      this.#write(clientId, {
        ...stored,
        fonts: [...stored.fonts.filter((one) => one !== same), font],
      })
    } catch (error) {
      rmSync(file, { force: true })
      throw error
    }
    if (same !== undefined) {
      rmSync(join(this.#folder(clientId), `${same.id}.${same.format}`), { force: true })
    }
    return this.sheet(clientId)
  }

  readFont(clientId: string, id: string): Buffer | undefined {
    if (this.#dir === undefined || !isClientId(clientId)) return undefined
    const font = this.#read(clientId).fonts.find((one) => one.id === id)
    if (font === undefined) return undefined
    try {
      return readFileSync(join(this.#folder(clientId), `${font.id}.${font.format}`))
    } catch {
      return undefined
    }
  }

  #hasImage(clientId: string, id: string, image: Buffer): boolean {
    try {
      const path = mediaPath({ clientId, id, mime: "image/png" })
      return readFileSync(join(this.#dir ?? "", path)).equals(image)
    } catch {
      return false
    }
  }

  #change(stored: Stored, action: BrandAction): Stored {
    const { items, proposals } = stored
    switch (action.kind) {
      case "accept": {
        const chosen = this.#chosen(proposals, action.ids)
        let next = [...items]
        for (const { id, target, draft } of chosen) {
          const at = next.findIndex((item) => item.id === target)
          if (draft === undefined) next = next.filter((item) => item.id !== target)
          else if (at === -1) next.push({ id, ...draft })
          else next[at] = { id: next[at]?.id ?? id, ...draft }
        }
        return {
          ...stored,
          items: next,
          proposals: proposals.filter((one) => !chosen.includes(one)),
        }
      }
      case "reject": {
        const chosen = this.#chosen(proposals, action.ids)
        const values = chosen.flatMap(({ draft }) => (draft === undefined ? [] : [draft.value]))
        return {
          ...stored,
          proposals: proposals.filter((one) => !chosen.includes(one)),
          rejected: [...stored.rejected, ...values].slice(-MAX_REJECTED),
        }
      }
      case "save": {
        const { id, value } = action
        const waiting = proposals.find((one) => one.id === id)
        const itemId = waiting === undefined ? id : (waiting.target ?? id)
        const before = waiting?.draft ?? items.find((item) => item.id === id)
        if (before === undefined) throw this.#unknown()
        if (before.value.kind !== value.kind) {
          throw new BrandError("malformed_request", "No se puede cambiar el tipo de un dato.")
        }
        const evidence =
          "imageId" in value ? { ...before.evidence, person: true } : { images: [], person: true }
        const saved: BrandItem = { id: itemId, value, evidence }
        return {
          ...stored,
          items: items.some((item) => item.id === itemId)
            ? items.map((item) => (item.id === itemId ? saved : item))
            : [...items, saved],
          proposals: proposals.filter((one) => one !== waiting && one.target !== itemId),
        }
      }
      case "remove":
        if (!items.some(({ id }) => id === action.id)) throw this.#unknown()
        return {
          ...stored,
          items: items.filter(({ id }) => id !== action.id),
          proposals: proposals.filter(({ target }) => target !== action.id),
        }
      case "restore": {
        const version = stored.versions.find(({ at }) => at === action.at)
        if (version === undefined) throw this.#unknown()
        const ids = new Set(version.items.map(({ id }) => id))
        return {
          ...stored,
          items: version.items,
          proposals: proposals.filter(({ target }) => target === undefined || ids.has(target)),
        }
      }
      case "remove_font":
        if (!stored.fonts.some(({ id }) => id === action.id)) throw this.#unknown()
        return { ...stored, fonts: stored.fonts.filter(({ id }) => id !== action.id) }
    }
  }

  #chosen(proposals: readonly BrandProposal[], ids: readonly string[]): readonly BrandProposal[] {
    const chosen = proposals.filter(({ id }) => ids.includes(id))
    if (chosen.length !== new Set(ids).size) throw this.#unknown()
    return chosen
  }

  #unknown(): BrandError {
    return new BrandError("unknown_item", "Este dato ya no está en la marca.")
  }

  #notSaved(): BrandError {
    return new BrandError("brand_failed", "La marca no se pudo guardar en el disco.")
  }

  #requireClient(clientId: string): void {
    if (!this.#clients.list().some(({ id }) => id === clientId)) {
      throw new BrandError("unknown_client", "Este cliente no existe.")
    }
  }

  #folder(clientId: string): string {
    if (this.#dir === undefined || !isClientId(clientId)) throw this.#notSaved()
    return join(this.#dir, "brand", clientId)
  }

  #key(clientId: string): string {
    if (!isClientId(clientId)) throw this.#notSaved()
    return `brand/${clientId}/${BRAND_FILE}`
  }

  #read(clientId: string): Stored {
    if (this.#dir === undefined) return EMPTY
    const key = this.#key(clientId)
    const stored = readRecord(this.#dir, key)
    if (stored === undefined) return EMPTY
    const parsed = parseStored(stored)
    if (parsed !== undefined) return parsed
    setRecordAside(this.#dir, key, "not a valid brand sheet")
    return EMPTY
  }

  #write(clientId: string, next: Stored): void {
    const key = this.#key(clientId)
    const body = JSON.stringify({ version: 1, ...next, revision: next.revision + 1 })
    if (this.#dir === undefined || !writeRecord(this.#dir, key, body)) throw this.#notSaved()
  }
}
