import { describe, expect, it } from "vitest"

import type { SessionUpdateNotification } from "../src/chat/acp"
import { reduceTimeline } from "../src/chat/model/reduce"
import type { AssistantMessageRow } from "../src/chat/model/rows"

/**
 * The shape a real agent's stream reaches the window in (M4): one chunk, then the terminal idle
 * transition — and nothing about the dialect.
 *
 * ACP v1 reports a turn's end in the `session/prompt` response and sends no idle transition for it;
 * v2 sends the idle transition and acknowledges the prompt. The window reads the same stream either
 * way, so the session layer writes the missing terminal frame and marks it `synthesized`. These are
 * the two cases that follow: with the frame the view's answer ends, without it the answer would
 * still be streaming when the turn is already over — the symptom a real agent produced.
 *
 * The frames are the wire shapes themselves, spelled out here instead of imported from the session
 * layer: what a consumer receives is JSON, and a test that shared the producer's code would prove
 * only that the code agrees with itself. What the rows *look like* is the acceptance lane's job;
 * this is the derived state the rows carry.
 */
const CHUNK: SessionUpdateNotification = {
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId: "ses_real",
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: "msg_real",
      content: { type: "text", text: "hola desde el agente" },
    },
  },
}

/** The frame the session layer writes for a v1 turn, marked with its author. */
const SYNTHESIZED_IDLE = {
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId: "ses_real",
    update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
  },
  synthesized: {
    by: "session-layer",
    reason: "the agent reported the turn's end in its session/prompt response",
  },
} as unknown as SessionUpdateNotification

function assistantRow(notifications: readonly SessionUpdateNotification[]): AssistantMessageRow {
  const row = reduceTimeline(notifications).find(
    (candidate): candidate is AssistantMessageRow => candidate.kind === "assistant-message",
  )
  if (row === undefined) throw new Error("the stream derived no assistant row")
  return row
}

describe("the terminal frame a v1 agent leaves to the session layer", () => {
  it("ends the answer once the session layer supplies it, and the mark changes no row", () => {
    const ended = assistantRow([CHUNK, SYNTHESIZED_IDLE])

    expect(ended.text).toBe("hola desde el agente")
    expect(ended.state).toBe("complete")
    // One row, not two: the terminal frame closes the message instead of starting anything.
    expect(reduceTimeline([CHUNK, SYNTHESIZED_IDLE])).toHaveLength(1)
  })

  it("would leave the answer streaming without it, which is why the session layer supplies it", () => {
    expect(assistantRow([CHUNK]).state).toBe("streaming")
  })
})
