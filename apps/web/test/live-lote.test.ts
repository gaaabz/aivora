import type { Piece, ProviderEvent, SessionThreadSummary, TurnItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { LiveLoteCardView } from "../src/chat/live-lote"
import {
  dateLabel,
  lotesChangeKey,
  mediaLabel,
  shownLote,
  toolCallsDone,
  withLoteRows,
} from "../src/chat/live-lote-model"
import { projectProviderRows } from "../src/chat/provider-rows"
import { reduceProviderEvents } from "../src/chat/provider-state"
import { ProviderTimeline } from "../src/chat/timeline/provider-timeline"
import { ConversationProvider } from "../src/layout/conversation-context"
import { ViewProvider } from "../src/layout/view-context"
import { lotesOfThread } from "../src/lotes/thread-lotes"

const AT = "2026-12-22T10:00:00.000Z"

function piece(id: string, loteId = "l1", extra: Partial<Piece> = {}): Piece {
  return {
    id,
    loteId,
    clientId: "c1",
    revision: 1,
    status: "draft",
    network: "instagram",
    format: "post",
    text: `Texto ${id}`,
    hashtags: ["#lima"],
    media: [],
    ...extra,
  }
}

const SNAPSHOT = {
  lotes: [
    { id: "l1", clientId: "c1", threadId: "main" },
    { id: "l2", clientId: "c1", threadId: "other" },
    { id: "l3", clientId: "c1", threadId: "main" },
  ],
  pieces: [piece("a"), piece("b"), piece("x", "l2"), piece("c", "l3")],
}
const LOTES = lotesOfThread(SNAPSHOT, "main")

function item(ordinal: number, fields: Record<string, unknown>): ProviderEvent {
  return {
    seq: ordinal,
    type: "item.upserted",
    item: {
      id: `i${ordinal}`,
      runId: "r1",
      ordinal,
      status: "completed",
      startedAt: AT,
      completedAt: AT,
      updatedAt: AT,
      ...fields,
    } as TurnItem,
  }
}

const STATE = reduceProviderEvents([
  item(1, { type: "user_message", text: "Prepara un lote", inputIntent: "turn_start" }),
  item(2, {
    type: "dynamic_tool",
    name: "mcp__aivora_app__save_lote",
    input: {},
    output: '{"loteId":"l1"}',
  }),
  item(3, { type: "assistant_message", text: "Listo", streaming: false }),
  item(4, {
    type: "dynamic_tool",
    name: "save_lote",
    input: {},
    output: [{ type: "inputText", text: '{"loteId":"l3"}' }],
  }),
])

describe("the lotes of a conversation", () => {
  it("keeps only the lotes saved in it", () => {
    expect(LOTES.map((lote) => [lote.id, lote.pieces.map(({ id }) => id)])).toEqual([
      ["l1", ["a", "b"]],
      ["l3", ["c"]],
    ])
  })

  it("puts each card after the call that saved it, for Claude and for Codex", () => {
    const rows = withLoteRows(projectProviderRows(STATE), STATE.items, LOTES)
    expect(rows.map((row) => row.kind)).toEqual([
      "provider-user",
      "provider-work-group",
      "provider-lote",
      "provider-assistant",
      "provider-work-group",
      "provider-lote",
    ])
  })

  it("keeps the card of a lote whose call is no longer in the history", () => {
    expect(withLoteRows([], [], LOTES).map((row) => row.id)).toEqual(["lote:l1", "lote:l3"])
  })

  it("asks again after each finished tool call and when another conversation moves", () => {
    expect(toolCallsDone(STATE.items)).toBe(2)
    const thread: SessionThreadSummary = {
      id: "other",
      title: "Otra",
      status: "running",
      providerId: "claude",
      instanceId: "claude",
      updatedAt: AT,
    }
    const before = lotesChangeKey("main", STATE, [thread])
    expect(lotesChangeKey("main", STATE, [{ ...thread }])).toBe(before)
    expect(lotesChangeKey("main", { items: [] }, [thread])).not.toBe(before)
    expect(lotesChangeKey("main", STATE, [{ ...thread, status: "completed" }])).not.toBe(before)
  })

  it("shows the lote of the chosen piece, or the latest one", () => {
    expect(shownLote(LOTES, "b")).toMatchObject({ lote: { id: "l1" }, piece: { id: "b" } })
    expect(shownLote(LOTES, "x")).toMatchObject({ lote: { id: "l3" }, piece: { id: "c" } })
    expect(shownLote([], "a")).toBeUndefined()
  })

  it("keeps the day and the hour as they were chosen", () => {
    const label = dateLabel({ date: "2027-01-10", time: "09:30", timeZone: "America/Lima" })
    expect(label).toContain("10")
    expect(label).toContain("09:30 (America/Lima)")
    expect(dateLabel(undefined)).toBe("Sin fecha")
  })

  it("says that a piece has no image or video yet", () => {
    expect(mediaLabel(piece("a"))).toBe("Sin imagen todavía")
    expect(mediaLabel(piece("a", "l1", { format: "video" }))).toBe("Sin vídeo todavía")
  })
})

describe("the live lote on screen", () => {
  const noop = (): void => undefined

  it("draws the card in the timeline without invented images", () => {
    const rows = withLoteRows(projectProviderRows(STATE), STATE.items, LOTES)
    const html = renderToStaticMarkup(
      createElement(
        ViewProvider,
        null,
        createElement(ConversationProvider, null, createElement(ProviderTimeline, { rows })),
      ),
    )
    expect(html).toContain("Lote de 2 piezas")
    expect(html).toContain("Texto a")
    expect(html).toContain("Sin imagen todavía")
    expect(html).toContain("Revisar en lote")
    expect(html.match(/aria-label="Crear gráfica /g)).toHaveLength(3)
    expect(html.match(/aria-label="Aprobar texto /g)).toHaveLength(3)
    expect(html).not.toContain("Aprobar todas")
  })

  it("says how many pieces the card leaves out", () => {
    const pieces = Array.from({ length: 8 }, (_, index) => piece(`p${index}`))
    const html = renderToStaticMarkup(
      createElement(LiveLoteCardView, { lote: { id: "l1", pieces }, onOpen: noop }),
    )
    expect(html).toContain("Y 2 más en el lote")
  })

  it("marks the pieces with unsaved changes", () => {
    const [lote] = LOTES
    if (lote === undefined) throw new Error("missing lote")
    const html = renderToStaticMarkup(
      createElement(LiveLoteCardView, { lote, isUnsaved: (id) => id === "b", onOpen: noop }),
    )
    expect(html.match(/Cambios sin guardar/g)).toHaveLength(1)
  })

  it("asks for nothing while the agent works and says what is being prepared", () => {
    const pieces = [piece("a"), piece("b", "l1", { network: "facebook" })]
    const render = (working: boolean): string =>
      renderToStaticMarkup(
        createElement(LiveLoteCardView, {
          lote: { id: "l1", pieces },
          working,
          onOpen: noop,
          onApprove: async () => undefined,
          onCreateVisual: async () => undefined,
        }),
      )
    const busy = render(true)
    expect(busy.match(/Preparando la imagen…/g)).toHaveLength(1)
    expect(busy).not.toMatch(/Aprobar|Crear gráfica/)
    const ended = render(false)
    expect(ended).not.toContain("Preparando")
    expect(ended.match(/aria-label="Crear gráfica /g)).toHaveLength(1)
    expect(ended.match(/aria-label="Aprobar /g)).toHaveLength(1)
    expect(ended).toContain("Aprobar todas")
  })

  it("offers the text first, and then only the picture", () => {
    const image = { id: "i1", type: "image", mime: "image/png", width: 1080, height: 1350 } as const
    const render = (extra: Partial<Piece>): string =>
      renderToStaticMarkup(
        createElement(LiveLoteCardView, {
          lote: { id: "l1", pieces: [piece("a", "l1", extra)] },
          onOpen: noop,
          onApprove: async () => undefined,
          onApproveText: async () => undefined,
          onCreateVisual: async () => undefined,
        }),
      )
    const labels = (html: string) =>
      [...html.matchAll(/aria-label="([^"]*) Instagram/g)].map(([, label]) => label)
    expect(labels(render({}))).toEqual(["Aprobar texto", "Crear gráfica"])
    expect(labels(render({ approvedParts: ["text"] }))).toEqual(["Crear gráfica"])
    const ready = render({ approvedParts: ["text"], media: [image] })
    expect(labels(ready)).toEqual(["Aprobar gráfica"])
    expect(ready).toContain("Texto aprobado")
    expect(labels(render({ media: [image] }))).toEqual(["Aprobar"])
  })

  it("does not offer to approve a piece with unsaved changes or already approved", () => {
    const text = { network: "facebook" } as const
    const pieces = [
      piece("a", "l1", text),
      piece("b", "l1", text),
      piece("c", "l1", { ...text, status: "approved" }),
    ]
    const html = renderToStaticMarkup(
      createElement(LiveLoteCardView, {
        lote: { id: "l1", pieces },
        isUnsaved: (id) => id === "b",
        onOpen: noop,
        onApprove: async () => undefined,
      }),
    )
    expect(html.match(/aria-label="Aprobar /g)).toHaveLength(1)
  })
})
