import {
  type LotesBridge,
  type LotesOutcome,
  MISSING_MEDIA_MESSAGE,
  type PersonLoteCommand,
  type Piece,
} from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  createLotesStore,
  NO_LOTES_BRIDGE_MESSAGE,
  readLotesBridge,
  STALE_PIECE_MESSAGE,
} from "../src/lotes/lotes-store"
import {
  approvePiece,
  approveTextAndRequest,
  markApproved,
  requestPieceFix,
  reschedulePiece,
  scheduleLote,
  scheduleProblem,
} from "../src/lotes/piece-actions"
import { lotesOfThread } from "../src/lotes/thread-lotes"
import { at, piece } from "./lotes-fixture"

const LOTE = { id: "l1", clientId: "ca" }
const APPROVE: PersonLoteCommand = { kind: "approve", pieceId: "p1", revision: 1 }

function textPiece(overrides: Partial<Piece> = {}): Piece {
  return piece({ network: "facebook", ...overrides })
}

function listed(...pieces: readonly Piece[]): LotesOutcome {
  return { ok: true, lotes: [LOTE], pieces }
}

function refused(code: "stale_revision" | "lotes_failed", message = "No se pudo."): LotesOutcome {
  return { ok: false, refusal: { code, message } }
}

function savingBridge(initial: Piece, failOn?: PersonLoteCommand["kind"]) {
  let saved = initial
  const kinds: string[] = []
  const bridge: LotesBridge = {
    listLotes: async () => listed(saved),
    changeLote: async (command) => {
      kinds.push(command.kind)
      if (command.kind === "create" || command.kind === "resolve" || command.kind === failOn)
        return refused("lotes_failed")
      if (command.revision !== saved.revision) return refused("stale_revision")
      const revision = saved.revision + 1
      if (command.kind === "edit") {
        saved = { ...saved, ...command.content, revision, status: "draft" }
      } else if (command.kind === "approve") {
        saved = { ...saved, revision, status: "approved" }
      } else if (command.kind === "approve_text") {
        saved = { ...saved, revision, status: "draft", approvedParts: ["text"] }
      } else {
        if (saved.status !== "approved") return refused("lotes_failed")
        saved = { ...saved, revision, status: "scheduled", schedule: command.schedule }
      }
      return listed(saved)
    },
  }
  return { bridge, kinds, saved: () => saved }
}

describe("lotes store", () => {
  it("recognizes only a complete bridge", () => {
    const { bridge } = savingBridge(piece())
    expect(readLotesBridge(bridge)).toBe(bridge)
    expect(readLotesBridge({ listLotes: bridge.listLotes })).toBeUndefined()
    expect(readLotesBridge(undefined)).toBeUndefined()
  })

  it("says why there are no lotes without a bridge", async () => {
    const store = createLotesStore(undefined)
    await store.load()
    expect(store.getSnapshot()).toMatchObject({ status: "error", error: NO_LOTES_BRIDGE_MESSAGE })
  })

  it("replaces only the changed piece and keeps the order", async () => {
    const store = createLotesStore({
      listLotes: async () => listed(piece(), piece({ id: "p2" })),
      changeLote: async () => listed(piece({ revision: 2, status: "approved" })),
    })
    await store.load()
    await store.change(APPROVE)
    expect(store.getSnapshot().pieces.map(({ id, status }) => [id, status])).toEqual([
      ["p1", "approved"],
      ["p2", "draft"],
    ])
  })

  it("reloads the piece and says so when its revision is old", async () => {
    const current = piece({ revision: 4, text: "Texto nuevo" })
    const store = createLotesStore(savingBridge(current).bridge, {
      status: "ready",
      lotes: [LOTE],
      pieces: [piece()],
    })
    await expect(store.change(APPROVE)).resolves.toMatchObject({
      ok: false,
      refusal: { code: "stale_revision", message: STALE_PIECE_MESSAGE },
    })
    expect(store.getSnapshot().pieces).toEqual([current])
  })

  it("keeps the last pieces with an error when nothing answers", async () => {
    const store = createLotesStore(
      {
        listLotes: async () => {
          throw new Error("canal cerrado")
        },
        changeLote: async () => refused("stale_revision", "Versión vieja."),
      },
      { status: "ready", lotes: [LOTE], pieces: [piece()] },
    )
    await expect(store.change(APPROVE)).resolves.toMatchObject({
      refusal: { message: "Versión vieja." },
    })
    expect(store.getSnapshot()).toMatchObject({
      status: "error",
      error: "canal cerrado",
      pieces: [{ id: "p1", status: "draft" }],
    })
  })

  it("does not let a slow list overwrite a later change", async () => {
    let answer: (outcome: LotesOutcome) => void = () => undefined
    const store = createLotesStore({
      listLotes: () =>
        new Promise((resolve) => {
          answer = resolve
        }),
      changeLote: async () => listed(piece({ revision: 2, status: "approved" })),
    })
    const loading = store.load()
    const changing = store.change(APPROVE)
    await Promise.resolve()
    answer(listed(piece()))
    await Promise.all([loading, changing])
    expect(store.getSnapshot().pieces[0]?.status).toBe("approved")
  })
})

describe("piece actions", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const next = at("2027-01-01", "00:00")

  it("approves and schedules a draft, and leaves one without date approved", async () => {
    const dated = savingBridge(textPiece())
    await expect(approvePiece(dated.bridge.changeLote, textPiece())).resolves.toBeUndefined()
    expect(dated.saved().status).toBe("scheduled")
    const undated = textPiece({ schedule: undefined })
    const idea = savingBridge(undated)
    await expect(approvePiece(idea.bridge.changeLote, undated)).resolves.toBeUndefined()
    expect(idea.saved().status).toBe("approved")
  })

  it("only schedules a piece that was already approved", async () => {
    const approved = textPiece({ status: "approved" })
    const { bridge, kinds } = savingBridge(approved)
    await approvePiece(bridge.changeLote, approved)
    expect(kinds).toEqual(["schedule"])
  })

  it("leaves a scheduled or approved piece scheduled at the new date", async () => {
    for (const [status, steps] of [
      ["scheduled", ["edit", "approve", "schedule"]],
      ["approved", ["schedule"]],
    ] as const) {
      const before = textPiece({ status })
      const { bridge, kinds, saved } = savingBridge(before)
      await expect(reschedulePiece(bridge.changeLote, before, next)).resolves.toBeUndefined()
      expect(kinds).toEqual(steps)
      expect(saved()).toMatchObject({ status: "scheduled", schedule: next, text: before.text })
    }
  })

  it("only changes the date of a draft or a failed piece", async () => {
    for (const status of ["draft", "failed"] as const) {
      const before = textPiece({ status })
      const { bridge, saved } = savingBridge(before)
      await expect(reschedulePiece(bridge.changeLote, before, next)).resolves.toBeUndefined()
      expect(saved()).toMatchObject({ status: "draft", schedule: next })
    }
  })

  it("shows the real state when a middle step fails", async () => {
    const before = textPiece({ status: "scheduled" })
    const { bridge } = savingBridge(before, "approve")
    const store = createLotesStore(bridge)
    await store.load()
    const message = await reschedulePiece(store.change, before, next)
    expect(message).toContain("El cambio quedó a medias")
    expect(message).toContain("No se pudo.")
    expect(store.getSnapshot().pieces[0]).toMatchObject({ status: "draft", schedule: next })
  })

  it("touches nothing when the new date is past or does not exist", async () => {
    const before = textPiece({ status: "scheduled" })
    const { bridge, kinds } = savingBridge(before)
    await expect(
      reschedulePiece(bridge.changeLote, before, at("2026-12-10", "06:59")),
    ).resolves.toBe("La fecha debe estar en el futuro.")
    await expect(
      reschedulePiece(bridge.changeLote, before, at("2027-03-14", "02:30", "America/New_York")),
    ).resolves.toContain("cambio de hora")
    expect(kinds).toEqual([])
  })

  it("compares with now in the time zone of the piece", () => {
    expect(scheduleProblem(at("2026-12-10", "07:01", "America/Lima"))).toBeUndefined()
    expect(scheduleProblem(at("2026-12-10", "07:01", "Europe/Madrid"))).toBeDefined()
  })

  it("approves without scheduling when only the approval is asked", async () => {
    const { bridge, kinds, saved } = savingBridge(textPiece())
    await expect(markApproved(bridge.changeLote, textPiece())).resolves.toBeUndefined()
    expect(kinds).toEqual(["approve"])
    expect(saved().status).toBe("approved")
  })

  it("says piece by piece what was scheduled, what was not and why", async () => {
    const pieces = [
      textPiece({ id: "ok", status: "approved" }),
      textPiece({ id: "draft" }),
      textPiece({ id: "undated", status: "approved", schedule: undefined }),
      textPiece({ id: "past", status: "approved", schedule: at("2026-12-01") }),
      textPiece({ id: "typing", status: "approved" }),
      textPiece({ id: "refused", status: "approved" }),
      textPiece({ id: "done", status: "scheduled" }),
    ]
    const asked: string[] = []
    const reports = await scheduleLote(
      async (command) => {
        if (command.kind !== "schedule") throw new Error("unexpected change")
        asked.push(command.pieceId)
        return command.pieceId === "ok"
          ? listed(textPiece({ id: "ok", status: "scheduled", revision: 2 }))
          : refused("lotes_failed", "Disco lleno.")
      },
      pieces,
      (id) => id === "typing",
    )
    expect(asked).toEqual(["ok", "refused"])
    expect(reports.map(({ pieceId, outcome, message }) => [pieceId, outcome, message])).toEqual([
      ["ok", "scheduled", "Programada."],
      ["draft", "rejected", "Falta aprobarla."],
      ["undated", "rejected", "No tiene fecha."],
      ["past", "rejected", "La fecha debe estar en el futuro."],
      ["typing", "rejected", "Tiene cambios sin guardar."],
      ["refused", "rejected", "Disco lleno."],
      ["done", "already", "Ya estaba programada."],
    ])
  })

  it("schedules nothing without the media the piece needs", async () => {
    for (const status of ["approved", "scheduled"] as const) {
      const before = piece({ status })
      const { bridge, kinds } = savingBridge(before)
      await expect(reschedulePiece(bridge.changeLote, before, next)).resolves.toBe(
        MISSING_MEDIA_MESSAGE,
      )
      expect(kinds).toEqual([])
    }
    const approved = piece({ status: "approved" })
    const { bridge } = savingBridge(approved)
    await expect(scheduleLote(bridge.changeLote, [approved], () => false)).resolves.toEqual([
      { pieceId: "p1", outcome: "rejected", message: MISSING_MEDIA_MESSAGE },
    ])
  })

  it("sends a fix with the revision the agent can edit", async () => {
    const seen: Piece[] = []
    const send = async (current: Piece): Promise<string | undefined> => {
      seen.push(current)
      return undefined
    }
    const draft = savingBridge(piece())
    await requestPieceFix(draft.bridge.changeLote, piece(), send)
    expect(draft.kinds).toEqual([])
    const before = piece({ status: "scheduled", revision: 3 })
    const scheduled = savingBridge(before)
    await requestPieceFix(scheduled.bridge.changeLote, before, send)
    expect(seen.map(({ status, revision }) => [status, revision])).toEqual([
      ["draft", 1],
      ["draft", 4],
    ])
    expect(seen[1]).toMatchObject({ text: before.text, schedule: before.schedule })
  })

  it("saves the approval of the text before asking, and keeps it when the sending fails", async () => {
    const { bridge, kinds, saved } = savingBridge(piece())
    const send = vi.fn(async () => "Sin sesión.")
    await expect(approveTextAndRequest(bridge.changeLote, piece(), send)).resolves.toBe(
      "El texto quedó aprobado, pero la petición al agente no se envió. Sin sesión.",
    )
    expect(kinds).toEqual(["approve_text"])
    expect(send).toHaveBeenCalledWith(saved())
    expect(saved()).toMatchObject({ status: "draft", approvedParts: ["text"] })
    send.mockClear()
    const refusing = savingBridge(piece(), "approve_text")
    await approveTextAndRequest(refusing.bridge.changeLote, piece(), send)
    expect(send).not.toHaveBeenCalled()
  })

  it("does not send a fix when the piece changed, and says when only the sending failed", async () => {
    const before = piece({ status: "approved" })
    const send = vi.fn(async () => "Sin sesión.")
    const stale = savingBridge({ ...before, revision: 9 })
    await expect(requestPieceFix(stale.bridge.changeLote, before, send)).resolves.toBe(
      "No se pudo.",
    )
    expect(send).not.toHaveBeenCalled()
    await expect(
      requestPieceFix(savingBridge(before).bridge.changeLote, before, send),
    ).resolves.toBe("La pieza volvió a borrador, pero el cambio no se envió. Sin sesión.")
  })
})

describe("one reader for the chat and the calendar", () => {
  it("shows a change made by the agent or by the person in the same data", async () => {
    let saved = piece()
    const lote = { ...LOTE, threadId: "main" }
    const store = createLotesStore({
      listLotes: async () => ({ ok: true, lotes: [lote], pieces: [saved] }),
      changeLote: async () => {
        saved = { ...saved, revision: saved.revision + 1, status: "approved" }
        return { ok: true, lotes: [lote], pieces: [saved] }
      },
    })
    const inChat = () => lotesOfThread(store.getSnapshot(), "main")[0]?.pieces[0]
    await store.load()
    saved = { ...saved, revision: 2, text: "Corregido por el agente" }
    await store.load()
    expect(inChat()).toMatchObject({ text: "Corregido por el agente", revision: 2 })
    await store.change({ kind: "approve", pieceId: "p1", revision: 2 })
    expect(inChat()).toBe(store.getSnapshot().pieces[0])
    expect(inChat()?.status).toBe("approved")
  })
})
