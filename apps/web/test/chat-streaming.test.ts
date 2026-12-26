import { describe, expect, it } from "vitest"

import type { SessionUpdateNotification } from "../src/chat/acp"
import {
  applySessionUpdate,
  EMPTY_TIMELINE,
  reduceTimeline,
  type TimelineState,
} from "../src/chat/model/reduce"
import type { AssistantMessageRow, ChatRow, ReasoningRow } from "../src/chat/model/rows"
import { SESSION_UPDATES } from "./session-fixture"

/** One `session/update` as the stream carries it: the envelope, not a narrowed shape. */
const update = (payload: Record<string, unknown>): SessionUpdateNotification =>
  ({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "streaming-unit", update: payload },
  }) as SessionUpdateNotification

const chunk = (text: string, messageId = "m-1"): SessionUpdateNotification =>
  update({
    sessionUpdate: "agent_message_chunk",
    messageId,
    content: { type: "text", text },
  })

const thought = (text: string, messageId = "t-1"): SessionUpdateNotification =>
  update({
    sessionUpdate: "agent_thought_chunk",
    messageId,
    content: { type: "text", text },
  })

const idle = (): SessionUpdateNotification =>
  update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" })

/** The reducer's own step, applied one notification at a time: the incremental fold. */
const fold = (notifications: readonly SessionUpdateNotification[]): TimelineState =>
  notifications.reduce(applySessionUpdate, EMPTY_TIMELINE)

const assistantRows = (rows: readonly ChatRow[]): AssistantMessageRow[] =>
  rows.flatMap((row) => (row.kind === "assistant-message" ? [row] : []))

const reasoningRows = (rows: readonly ChatRow[]): ReasoningRow[] =>
  rows.flatMap((row) => (row.kind === "reasoning" ? [row] : []))

/** A turn that answers in three chunks and then closes, and one that only answers. */
const TURN: readonly SessionUpdateNotification[] = [
  chunk("Hola"),
  chunk(" desde"),
  chunk(" el stream"),
  idle(),
]

describe("the rows follow the fold while the turn runs", () => {
  it("carries, at every prefix, exactly the text the frames have delivered", () => {
    TURN.forEach((_notification, index) => {
      const prefix = TURN.slice(0, index + 1)
      const folded = fold(prefix).rows
      const oneShot = reduceTimeline(prefix)

      expect(folded, `after frame ${String(index + 1)}`).toEqual(oneShot)

      const [row] = assistantRows(folded)
      if (row === undefined) throw new Error(`no assistant row after frame ${String(index + 1)}`)

      expect(row.text, `text after frame ${String(index + 1)}`).toBe(
        ["Hola", "Hola desde", "Hola desde el stream", "Hola desde el stream"][index],
      )
    })
  })

  it("keeps the message open until the frame that closes it, then draws the whole answer", () => {
    const open = assistantRows(fold(TURN.slice(0, 3)).rows)
    const closed = assistantRows(fold(TURN).rows)

    expect(open.map((row) => row.state)).toEqual(["streaming"])
    expect(open[0]?.text).toBe("Hola desde el stream")
    expect(closed.map((row) => row.state)).toEqual(["complete"])
    expect(closed[0]?.text).toBe("Hola desde el stream")
  })
})

describe("the rest of the turn's frames reach the row they belong to", () => {
  it("extends one reasoning row as the thoughts stream in", () => {
    const rows = fold([thought("Pienso"), thought(" un poco")]).rows
    const reasoning = reasoningRows(rows)

    expect(reasoning).toHaveLength(1)
    expect(reasoning[0]?.text).toBe("Pienso un poco")
    expect(reasoning[0]?.state).toBe("streaming")
    // The same prefix equality the message body rests on, for the reasoning row.
    expect(rows).toEqual(reduceTimeline([thought("Pienso"), thought(" un poco")]))
  })

  it("opens the reasoning row while it streams and closes it with the turn", () => {
    const open = reasoningRows(fold([thought("Pienso")]).rows)[0]
    const closed = reasoningRows(fold([thought("Pienso"), idle()]).rows)[0]

    expect(open?.state).toBe("streaming")
    expect(closed?.state).toBe("complete")
  })

  it("draws a tool call the moment it starts, and updates that row in place", () => {
    const rows = fold([
      update({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Leer el archivo",
        kind: "read",
        status: "pending",
      }),
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "primera línea" } }],
      }),
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "listo" } }],
      }),
    ]).rows

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: "tool-call",
      id: "tool-call:call-1",
      title: "Leer el archivo",
      toolKind: "read",
      state: "completed",
      output: "listo",
    })
  })

  it("draws a tool call that arrives as an update alone, the way a v2 agent sends it", () => {
    // ACP v2's draft folded the start into the update: the first thing a v2 peer sends for a call is
    // `tool_call_update`. Ignoring it draws nothing for the whole call, which is the row the reader
    // needs most — the one that says the turn is working.
    const prefix = [
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-2",
        title: "Buscar en el repo",
        kind: "search",
        status: "in_progress",
      }),
    ]
    const rows = fold(prefix).rows

    expect(rows).toEqual([
      {
        kind: "tool-call",
        id: "tool-call:call-2",
        toolCallId: "call-2",
        title: "Buscar en el repo",
        toolKind: "search",
        state: "updated",
        output: null,
        fileChange: null,
      },
    ])

    const after = fold([
      ...prefix,
      update({ sessionUpdate: "tool_call_update", toolCallId: "call-2", status: "completed" }),
    ]).rows
    // In place: one row for the call, never a second one beside it.
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ id: "tool-call:call-2", state: "completed" })
  })

  it("still draws the fixture exactly as the batch reduce does", () => {
    const folded = SESSION_UPDATES.reduce(applySessionUpdate, EMPTY_TIMELINE).rows

    expect(folded).toEqual(reduceTimeline(SESSION_UPDATES))
    expect(folded.filter((row) => row.kind === "assistant-message")).not.toHaveLength(0)
  })
})
