import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LoteActor, Piece, PieceCommand, PieceContent, PieceMedia } from "@aivora/contracts"
import { MISSING_MEDIA_MESSAGE, PIECE_STATUSES } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ClientsStore } from "../src/clients/clients-store.ts"
import { writeRecord } from "../src/database.ts"
import { LOTES_FILE, LotesStore } from "../src/lotes/lotes-store.ts"
import { startServer } from "../src/server.ts"
import { refuseWrites, removeData, setAsideIn } from "./lib/database.ts"

const NOW = Date.parse("2026-12-22T12:00:00Z")
const SCHEDULE = { date: "2026-12-22", time: "07:01", timeZone: "America/Lima" }
const CONTENT: PieceContent = {
  network: "facebook",
  format: "post",
  text: "Hola",
  hashtags: ["#lima"],
  media: [],
}
const IMAGE: PieceMedia = {
  id: "img-1",
  type: "image",
  mime: "image/png",
  width: 1080,
  height: 1080,
}

let dir: string
let clientId: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-lotes-"))
  const [client] = new ClientsStore({ dir }).save({
    name: "Sol",
    initials: "S",
    color: "#22C55E",
    brandNotes: "",
  })
  clientId = client?.id as string
})

afterEach(() => {
  removeData(dir)
})

function open(): LotesStore {
  return new LotesStore({ dir, clients: new ClientsStore({ dir }), now: () => NOW })
}

function create(store: LotesStore, content: PieceContent = CONTENT): Piece {
  return store.apply("agent", { kind: "create", clientId, threadId: "main", pieces: [content] })
    .pieces[0] as Piece
}

type Step = PieceCommand extends infer C
  ? C extends PieceCommand
    ? Omit<C, "pieceId" | "revision">
    : never
  : never

const EDIT: Step = { kind: "edit", content: { ...CONTENT, text: "Otro" } }
const APPROVE: Step = { kind: "approve" }
const APPROVE_TEXT: Step = { kind: "approve_text" }
const PROGRAM: Step = { kind: "schedule", schedule: SCHEDULE }
const EVIDENCE = { text: "Tu publicación está publicada" }
const PUBLISH: Step = { kind: "publish", outcome: "published", evidence: EVIDENCE }
const IN_META: Step = { ...PUBLISH, outcome: "scheduled_in_meta" }
const DOUBT: Step = { kind: "doubt", failure: "No se sabe" }
const RESOLVE: Step = { kind: "resolve", outcome: "failed" }
const FAIL: Step = { kind: "fail", failure: "Sin conexión" }

function step(store: LotesStore, actor: LoteActor, piece: Piece, change: Step): Piece {
  const command = { ...change, pieceId: piece.id, revision: piece.revision } as PieceCommand
  return store.apply(actor, command).pieces[0] as Piece
}

function pieceIn(store: LotesStore, status: Piece["status"]): Piece {
  let piece = create(store)
  if (status === "draft") return piece
  piece = step(store, "person", piece, APPROVE)
  if (status === "approved") return piece
  piece = step(store, "person", piece, PROGRAM)
  if (status === "scheduled") return piece
  if (status === "failed") return step(store, "publisher", piece, FAIL)
  piece = step(store, "publisher", piece, DOUBT)
  if (status === "doubtful") return piece
  return step(store, "publisher", piece, status === "published" ? PUBLISH : IN_META)
}

function codeOf(action: () => unknown): unknown {
  try {
    action()
  } catch (error) {
    return (error as { code?: unknown }).code
  }
  return "accepted"
}

describe("LotesStore", () => {
  it("keeps lotes, pieces and the chosen moment after a restart", () => {
    const store = open()
    const piece = pieceIn(store, "scheduled")
    expect(piece).toEqual({
      ...CONTENT,
      id: piece.id,
      loteId: piece.loteId,
      clientId,
      revision: 3,
      status: "scheduled",
      schedule: SCHEDULE,
      approvedParts: ["text", "media"],
    })
    expect(open().list()).toEqual({
      lotes: [{ id: piece.loteId, clientId, threadId: "main" }],
      pieces: [piece],
    })
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([])
  })

  it("answers a change with the lote and the piece it touched only", () => {
    const store = open()
    create(store)
    const piece = create(store)
    const answer = store.apply("person", { kind: "approve", pieceId: piece.id, revision: 1 })
    expect(answer.lotes.map((lote) => lote.id)).toEqual([piece.loteId])
    expect(answer.pieces.map((changed) => changed.id)).toEqual([piece.id])
    expect(store.list().pieces.map((saved) => saved.status)).toEqual(["draft", "approved"])
  })

  it("needs an existing client; the conversation may be absent", () => {
    const store = open()
    const command = { kind: "create", clientId: "nobody", pieces: [CONTENT] } as const
    expect(codeOf(() => store.apply("person", command))).toBe("unknown_client")
    expect(store.list().lotes).toEqual([])
    expect(store.apply("person", { ...command, clientId }).lotes[0]).not.toHaveProperty("threadId")
  })

  it("refuses a change made on an old revision and keeps the newest one", () => {
    const store = open()
    const old = create(store)
    const newest = step(store, "person", old, EDIT)
    for (const change of [EDIT, APPROVE]) {
      expect(codeOf(() => step(store, "person", old, change))).toBe("stale_revision")
    }
    expect(open().list().pieces).toEqual([newest])
  })

  const steps = {
    edit: EDIT,
    approve: APPROVE,
    approve_text: APPROVE_TEXT,
    schedule: PROGRAM,
    publish: PUBLISH,
    doubt: DOUBT,
    resolve: RESOLVE,
    fail: FAIL,
  }
  const allowed: Record<string, string> = {
    "agent edit draft": "draft",
    "person edit draft": "draft",
    "person edit approved": "draft",
    "person edit scheduled": "draft",
    "person edit failed": "draft",
    "person approve draft": "approved",
    "person approve failed": "approved",
    "person approve_text draft": "draft",
    "person approve_text failed": "draft",
    "person schedule approved": "scheduled",
    "person resolve doubtful": "failed",
    "publisher publish doubtful": "published",
    "publisher doubt scheduled": "doubtful",
    "publisher doubt doubtful": "doubtful",
    "publisher fail scheduled": "failed",
  }

  it.each(["agent", "person", "publisher"] as const)(
    "allows the %s only its transitions",
    (actor) => {
      const reached: Record<string, string> = {}
      for (const [name, change] of Object.entries(steps)) {
        for (const status of PIECE_STATUSES) {
          const store = new LotesStore({ clients: new ClientsStore({ dir }), now: () => NOW })
          const piece = pieceIn(store, status)
          const code = codeOf(() => step(store, actor, piece, change))
          const saved = store.list().pieces[0] as Piece
          if (code === "accepted") {
            reached[`${actor} ${name} ${status}`] = saved.status
            expect(saved.revision).toBe(piece.revision + 1)
          } else {
            expect(["not_allowed", "invalid_transition"]).toContain(code)
            expect(saved).toEqual(piece)
          }
        }
      }
      expect(reached).toEqual(
        Object.fromEntries(Object.entries(allowed).filter(([key]) => key.startsWith(actor))),
      )
    },
  )

  it("approves and schedules only a piece that has the media it needs", () => {
    const store = open()
    const pending = create(store, { ...CONTENT, network: "instagram" })
    expect(() => step(store, "person", pending, APPROVE)).toThrow(MISSING_MEDIA_MESSAGE)
    const old = { ...pending, status: "approved" }
    const { lotes } = store.list()
    writeRecord(dir, LOTES_FILE, JSON.stringify({ version: 1, lotes, pieces: [old] }))
    const reopened = open()
    expect(reopened.list().pieces).toEqual([old])
    expect(() => step(reopened, "person", old as Piece, PROGRAM)).toThrow(MISSING_MEDIA_MESSAGE)
    expect(reopened.list().pieces).toEqual([old])
  })

  it("keeps the approval of the text until the text changes, and never approves the piece", () => {
    mkdirSync(join(dir, "media", clientId), { recursive: true })
    for (const id of ["img-1", "img-2"])
      writeFileSync(join(dir, "media", clientId, `${id}.png`), "")
    const store = open()
    const instagram = { ...CONTENT, network: "instagram" } as const
    const edit = (piece: Piece, content: Partial<PieceContent>): Piece =>
      step(store, "person", piece, {
        kind: "edit",
        content: { ...instagram, media: piece.media, ...content },
      })
    const text = step(store, "person", create(store, instagram), APPROVE_TEXT)
    expect(text).toMatchObject({ status: "draft", approvedParts: ["text"] })
    expect(open().list().pieces).toEqual([text])
    expect(() => step(store, "person", text, APPROVE)).toThrow(MISSING_MEDIA_MESSAGE)
    const pictured = edit(text, { media: [IMAGE] })
    expect(pictured.approvedParts).toEqual(["text"])
    const whole = step(store, "person", pictured, APPROVE)
    expect(whole).toMatchObject({ status: "approved", approvedParts: ["text", "media"] })
    const dated = edit(whole, { schedule: SCHEDULE })
    expect(dated).toMatchObject({ status: "draft", approvedParts: ["text", "media"] })
    const repictured = edit(dated, { media: [{ ...IMAGE, id: "img-2" }] })
    expect(repictured.approvedParts).toEqual(["text"])
    expect(edit(repictured, { text: "Otro" })).not.toHaveProperty("approvedParts")
  })

  it("saves a copy the person accepted as approved text of a draft", () => {
    const store = open()
    const { pieces } = store.apply("agent", {
      kind: "create",
      clientId,
      pieces: [{ ...CONTENT, textApproved: true }],
    })
    expect(pieces).toMatchObject([{ status: "draft", approvedParts: ["text"] }])
    expect(pieces[0]).not.toHaveProperty("textApproved")
  })

  it("asks only for what changed in a piece approved before the record", () => {
    const store = open()
    const { approvedParts: _parts, ...old } = pieceIn(store, "approved")
    const { lotes } = store.list()
    writeRecord(dir, LOTES_FILE, JSON.stringify({ version: 1, lotes, pieces: [old] }))
    expect(step(open(), "person", old, EDIT).approvedParts).toEqual(["media"])
  })

  it("keeps the evidence of Meta, or the word of the person", () => {
    const store = open()
    expect(pieceIn(store, "published")).toMatchObject({ evidence: EVIDENCE })
    const resolved = step(store, "person", pieceIn(store, "doubtful"), {
      kind: "resolve",
      outcome: "scheduled_in_meta",
    })
    expect(resolved).toMatchObject({
      status: "scheduled_in_meta",
      evidence: { text: "Confirmado por la persona en Meta." },
    })
    expect(resolved).not.toHaveProperty("failure")
    expect(open().list()).toEqual(store.list())
  })

  it("does not let the publisher create a lote", () => {
    const command = { kind: "create", clientId, pieces: [CONTENT] } as const
    expect(codeOf(() => open().apply("publisher", command))).toBe("not_allowed")
  })

  it("keeps the reason of a failure until the piece moves on", () => {
    const store = open()
    const failed = pieceIn(store, "failed")
    expect(open().list().pieces[0]?.failure).toBe("Sin conexión")
    expect(step(store, "person", failed, APPROVE)).not.toHaveProperty("failure")
  })

  it("schedules only a future moment that exists in its time zone", () => {
    const store = open()
    const piece = pieceIn(store, "approved")
    for (const schedule of [
      { ...SCHEDULE, time: "07:00" },
      { ...SCHEDULE, time: "11:00", timeZone: "Europe/Madrid" },
      { date: "2027-03-28", time: "02:30", timeZone: "Europe/Madrid" },
    ]) {
      expect(codeOf(() => step(store, "person", piece, { kind: "schedule", schedule }))).toBe(
        "invalid_schedule",
      )
    }
    expect(store.list().pieces).toEqual([piece])
  })

  it("asks for a saved media file, but keeps one that disappeared later", () => {
    const store = open()
    const content = { ...CONTENT, media: [IMAGE] }
    expect(codeOf(() => create(store, content))).toBe("unknown_media")
    mkdirSync(join(dir, "media", "other"), { recursive: true })
    writeFileSync(join(dir, "media", "other", "img-1.png"), "")
    expect(codeOf(() => create(store, content))).toBe("unknown_media")
    mkdirSync(join(dir, "media", clientId))
    const path = join(dir, "media", clientId, "img-1.png")
    writeFileSync(path, "")
    const piece = create(store, content)
    rmSync(path)
    expect(open().list().pieces).toEqual([piece])
    const edited = step(store, "person", piece, {
      kind: "edit",
      content: { ...content, text: "Otro" },
    })
    expect(edited.media).toEqual([IMAGE])
    const foreign = { ...IMAGE, id: "foreign" }
    writeFileSync(join(dir, "media", "other", "foreign.png"), "")
    const media = [{ ...IMAGE, versions: [foreign] }]
    expect(
      codeOf(() => step(store, "person", edited, { kind: "edit", content: { ...content, media } })),
    ).toBe("unknown_media")
  })

  it("remembers where a reused file was created and ignores what the caller claims", () => {
    const store = open()
    mkdirSync(join(dir, "media", clientId), { recursive: true })
    for (const id of ["img-1", "img-2"])
      writeFileSync(join(dir, "media", clientId, `${id}.png`), "")
    const source = create(store, { ...CONTENT, media: [{ ...IMAGE, loteId: "forged" }] })
    expect(source.media).toEqual([IMAGE])
    const target = pieceIn(store, "scheduled")
    const reused = step(store, "person", target, {
      kind: "edit",
      content: { ...CONTENT, media: [IMAGE] },
    })
    const marked = { ...IMAGE, loteId: source.loteId }
    expect(reused).toMatchObject({ status: "draft", media: [marked] })
    const newer = { ...IMAGE, id: "img-2" }
    const replaced = step(store, "person", reused, {
      kind: "edit",
      content: { ...CONTENT, media: [{ ...newer, versions: [IMAGE] }] },
    })
    expect(replaced.media).toEqual([{ ...newer, versions: [marked] }])
    expect(open().list().pieces).toContainEqual(replaced)
  })

  it.each([
    ["broken JSON", "{ nope"],
    ["another version", JSON.stringify({ version: 2, lotes: [], pieces: [] })],
    ["another shape", JSON.stringify({ version: 1, lotes: {}, pieces: [] })],
  ])("sets a damaged record aside untouched: %s", (_name, body) => {
    writeRecord(dir, LOTES_FILE, body)
    const store = open()
    expect(store.list()).toEqual({ lotes: [], pieces: [] })
    create(store)
    expect(setAsideIn(dir, LOTES_FILE)).toEqual([body])
    expect(open().list().pieces).toHaveLength(1)
  })

  it("does not claim a change was saved when the disk refuses", () => {
    const store = open()
    store.list()
    refuseWrites(dir, true)
    expect(codeOf(() => create(store))).toBe("lotes_failed")
    expect(store.list().pieces).toEqual([])
  })
})

describe("the lotes route", () => {
  const headers = { authorization: "Bearer launch", origin: "http://localhost:5173" }

  it("lists and changes as the person, and refuses with a code", async () => {
    const store = open()
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      lotes: store,
    })
    const url = `http://127.0.0.1:${server.port}/lotes`
    const post = async (body: unknown) => {
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) })
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    }
    try {
      expect((await fetch(url)).status).toBe(401)
      expect((await fetch(url, { method: "DELETE", headers })).status).toBe(405)
      const created = await post({ kind: "create", clientId, pieces: [CONTENT] })
      expect(created.status).toBe(200)
      expect(await (await fetch(url, { headers })).json()).toEqual(created.body)
      const [piece] = created.body.pieces as Piece[]
      const target = { pieceId: piece?.id, revision: 1 }
      expect(await post({ kind: "schedule", ...target, schedule: SCHEDULE })).toMatchObject({
        status: 409,
        body: { error: "invalid_transition" },
      })
      expect(await post({ ...PUBLISH, ...target, actor: "publisher" })).toMatchObject({
        status: 403,
        body: { error: "not_allowed" },
      })
      expect((await post({ kind: "approve", ...target })).status).toBe(200)
      expect(await post({ kind: "approve", ...target })).toMatchObject({
        status: 409,
        body: { error: "stale_revision" },
      })
      expect((await post({ kind: "approve", ...target, pieceId: "x" })).status).toBe(404)
      expect((await post({ kind: "nope" })).status).toBe(400)
      expect((await fetch(url, { method: "POST", headers, body: "{" })).status).toBe(400)
    } finally {
      await server.close()
    }
  })
})
