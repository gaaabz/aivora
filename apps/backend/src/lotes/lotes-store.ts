import { randomUUID } from "node:crypto"
import { statSync } from "node:fs"
import { join } from "node:path"
import {
  approvedPartsOf,
  EDITABLE_STATUSES,
  keptApprovals,
  type LoteActor,
  type LoteCommand,
  type LotesRefusalCode,
  type LotesSnapshot,
  lacksMedia,
  MISSING_MEDIA_MESSAGE,
  mediaPath,
  PIECE_PARTS,
  type Piece,
  type PieceCommand,
  type PieceMedia,
  type PieceMediaFile,
  type PiecePart,
  type PieceStatus,
  parseLotesSnapshot,
  scheduleInstant,
} from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"

export const LOTES_FILE = "lotes.json"

const EDITABLE: Readonly<Record<LoteActor, readonly PieceStatus[]>> = {
  agent: ["draft"],
  person: EDITABLE_STATUSES,
  publisher: [],
}

const TRANSITIONS: Readonly<
  Record<
    Exclude<PieceCommand["kind"], "edit">,
    { readonly actor: LoteActor; readonly from: readonly PieceStatus[] }
  >
> = {
  approve: { actor: "person", from: ["draft", "failed"] },
  approve_text: { actor: "person", from: ["draft", "failed"] },
  schedule: { actor: "person", from: ["approved"] },
  publish: { actor: "publisher", from: ["doubtful"] },
  doubt: { actor: "publisher", from: ["scheduled", "doubtful"] },
  resolve: { actor: "person", from: ["doubtful"] },
  fail: { actor: "publisher", from: ["scheduled"] },
}

const STATUS_NAMES: Readonly<Record<PieceStatus, string>> = {
  draft: "en borrador",
  approved: "aprobada",
  scheduled: "programada",
  scheduled_in_meta: "programada en Meta",
  published: "publicada",
  failed: "fallida",
  doubtful: "pendiente de comprobar en Meta",
}

const NOT_PUBLISHED = "La persona comprobó en Meta que no se publicó."
const CONFIRMED = { text: "Confirmado por la persona en Meta." }

function approvals(parts: readonly PiecePart[]): Pick<Piece, "approvedParts"> {
  return parts.length === 0 ? {} : { approvedParts: parts }
}

function filesOf(media: readonly PieceMedia[]): readonly PieceMediaFile[] {
  return media.flatMap((entry) => [entry, ...(entry.versions ?? [])])
}

export class LotesStoreError extends Error {
  readonly code: LotesRefusalCode

  constructor(code: LotesRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface LotesStoreOptions {
  readonly dir?: string
  readonly clients: Pick<ClientsStore, "list">
  readonly now?: () => number
  readonly isRecreation?: (clientId: string, id: string) => boolean
  readonly onChange?: (clientId: string) => void
}

export class LotesStore {
  readonly #dir: string | undefined
  readonly #clients: Pick<ClientsStore, "list">
  readonly #now: () => number
  readonly #isRecreation: (clientId: string, id: string) => boolean
  readonly #onChange: (clientId: string) => void
  #snapshot: LotesSnapshot | undefined

  constructor(options: LotesStoreOptions) {
    this.#dir = options.dir
    this.#clients = options.clients
    this.#now = options.now ?? Date.now
    this.#isRecreation = options.isRecreation ?? (() => false)
    this.#onChange = options.onChange ?? (() => undefined)
  }

  list(): LotesSnapshot {
    this.#snapshot ??= this.#load()
    return this.#snapshot
  }

  apply(actor: LoteActor, command: LoteCommand): LotesSnapshot {
    return command.kind === "create" ? this.#create(actor, command) : this.#change(actor, command)
  }

  #create(actor: LoteActor, command: Extract<LoteCommand, { kind: "create" }>): LotesSnapshot {
    if (actor === "publisher") {
      throw new LotesStoreError("not_allowed", "La publicación no puede crear lotes.")
    }
    const { clientId, threadId } = command
    if (!this.#clients.list().some((client) => client.id === clientId)) {
      throw new LotesStoreError("unknown_client", "Este cliente no existe.")
    }
    for (const { media } of command.pieces) this.#checkMedia(clientId, media)
    const lote = {
      id: randomUUID(),
      clientId,
      ...(threadId === undefined ? {} : { threadId }),
    }
    const pieces = command.pieces.map(
      ({ textApproved, ...content }): Piece => ({
        ...content,
        media: this.#withOrigin(clientId, lote.id, content.media),
        id: randomUUID(),
        loteId: lote.id,
        clientId,
        revision: 1,
        status: "draft",
        ...approvals(textApproved ? ["text"] : []),
      }),
    )
    const { lotes, pieces: previous } = this.list()
    this.#save({ lotes: [...lotes, lote], pieces: [...previous, ...pieces] })
    this.#onChange(clientId)
    return { lotes: [lote], pieces }
  }

  #change(actor: LoteActor, command: PieceCommand): LotesSnapshot {
    const { lotes, pieces } = this.list()
    const piece = pieces.find((candidate) => candidate.id === command.pieceId)
    if (piece === undefined) {
      throw new LotesStoreError("unknown_piece", "Esta pieza no existe.")
    }
    const from =
      command.kind === "edit"
        ? EDITABLE[actor]
        : TRANSITIONS[command.kind].actor === actor
          ? TRANSITIONS[command.kind].from
          : []
    if (from.length === 0) {
      throw new LotesStoreError("not_allowed", "Este cambio no te corresponde.")
    }
    if (piece.revision !== command.revision) {
      throw new LotesStoreError(
        "stale_revision",
        "La pieza cambió después de abrirla. Vuelve a cargarla antes de cambiarla.",
      )
    }
    if (!from.includes(piece.status)) {
      throw new LotesStoreError(
        "invalid_transition",
        `La pieza está ${STATUS_NAMES[piece.status]} y no admite este cambio.`,
      )
    }
    if ((command.kind === "approve" || command.kind === "schedule") && lacksMedia(piece)) {
      throw new LotesStoreError("invalid_transition", MISSING_MEDIA_MESSAGE)
    }
    const changed = this.#next(piece, command)
    this.#save({
      lotes,
      pieces: pieces.map((candidate) => (candidate === piece ? changed : candidate)),
    })
    this.#onChange(piece.clientId)
    return { lotes: lotes.filter((lote) => lote.id === piece.loteId), pieces: [changed] }
  }

  #next(piece: Piece, command: PieceCommand): Piece {
    const { failure: _failure, evidence: _evidence, ...current } = piece
    const revision = piece.revision + 1
    switch (command.kind) {
      case "edit": {
        const { id, loteId, clientId } = piece
        this.#checkMedia(clientId, command.content.media, piece.media)
        const media = this.#withOrigin(clientId, loteId, command.content.media)
        return {
          ...command.content,
          media,
          id,
          loteId,
          clientId,
          revision,
          status: "draft",
          ...approvals(keptApprovals(piece, command.content)),
        }
      }
      case "approve":
        return { ...current, revision, status: "approved", approvedParts: PIECE_PARTS }
      case "approve_text": {
        const approved = approvedPartsOf(piece)
        const approvedParts = PIECE_PARTS.filter(
          (part) => part === "text" || approved.includes(part),
        )
        return { ...current, revision, status: "draft", approvedParts }
      }
      case "schedule": {
        const instant = scheduleInstant(command.schedule)
        if (instant === undefined) {
          throw new LotesStoreError(
            "invalid_schedule",
            "Esa hora no existe en la zona horaria elegida por el cambio de hora.",
          )
        }
        if (instant <= this.#now()) {
          throw new LotesStoreError("invalid_schedule", "La fecha debe estar en el futuro.")
        }
        return { ...current, schedule: command.schedule, revision, status: "scheduled" }
      }
      case "publish":
        return { ...current, revision, status: command.outcome, evidence: command.evidence }
      case "doubt":
        return { ...current, revision, status: "doubtful", failure: command.failure }
      case "resolve":
        return command.outcome === "failed"
          ? { ...current, revision, status: "failed", failure: NOT_PUBLISHED }
          : { ...current, revision, status: command.outcome, evidence: CONFIRMED }
      case "fail":
        return { ...current, revision, status: "failed", failure: command.failure }
    }
  }

  #checkMedia(
    clientId: string,
    media: readonly PieceMedia[],
    known: readonly PieceMedia[] = [],
  ): void {
    const previous = filesOf(known)
    for (const { id, mime } of filesOf(media)) {
      if (previous.some((file) => file.id === id && file.mime === mime)) continue
      if (this.#isRecreation(clientId, id)) {
        throw new LotesStoreError(
          "not_allowed",
          "Esta imagen es una recreación para comprobar la marca. No puede entrar en una pieza ni publicarse.",
        )
      }
      if (!this.#hasFile(mediaPath({ clientId, id, mime }))) {
        throw new LotesStoreError(
          "unknown_media",
          `El archivo ${id} no está entre los del cliente.`,
        )
      }
    }
  }

  #withOrigin(
    clientId: string,
    loteId: string,
    media: readonly PieceMedia[],
  ): readonly PieceMedia[] {
    if (media.length === 0) return media
    const origins = new Map<string, string>()
    for (const piece of this.list().pieces) {
      if (piece.clientId !== clientId) continue
      for (const { id, loteId: origin = piece.loteId } of filesOf(piece.media)) {
        if (!origins.has(id)) origins.set(id, origin)
      }
    }
    const mark = ({ loteId: _claimed, ...file }: PieceMediaFile): PieceMediaFile => {
      const origin = origins.get(file.id)
      return origin === undefined || origin === loteId ? file : { ...file, loteId: origin }
    }
    return media.map(({ versions, ...file }) => ({
      ...mark(file),
      ...(versions === undefined ? {} : { versions: versions.map(mark) }),
    }))
  }

  #hasFile(path: string): boolean {
    if (this.#dir === undefined) return false
    return statSync(join(this.#dir, path), { throwIfNoEntry: false })?.isFile() ?? false
  }

  #save(next: LotesSnapshot): void {
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, LOTES_FILE, JSON.stringify({ version: 1, ...next }))
    ) {
      throw new LotesStoreError("lotes_failed", "El lote no se pudo guardar en el disco.")
    }
    this.#snapshot = next
  }

  #load(): LotesSnapshot {
    const empty: LotesSnapshot = { lotes: [], pieces: [] }
    if (this.#dir === undefined) return empty
    const stored = readRecord(this.#dir, LOTES_FILE)
    if (stored === undefined) return empty
    const parsed = parseLotesSnapshot(stored.version === 1 ? stored : undefined)
    if (parsed.ok) return parsed.value
    setRecordAside(this.#dir, LOTES_FILE, "not a valid lote list")
    return empty
  }
}
