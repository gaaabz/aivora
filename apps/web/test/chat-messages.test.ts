import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  LISTENING,
  type LiveNotification,
  type SessionFrame,
  sourceOf,
  withFrame,
} from "../src/chat/live-session"
import { MessageListView } from "../src/chat/messages"
import { type ChatMessage, messagesFromRows } from "../src/chat/messages-model"
import { AppLayout } from "../src/layout/app-layout"
import { ViewProvider } from "../src/layout/view-context"
import { SESSION_UPDATES } from "./session-fixture"

function notification(update: Record<string, unknown>): LiveNotification {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "fake", update },
  }
}

function eventFrames(events: readonly LiveNotification[], from = 1): SessionFrame[] {
  return events.map((event, index) => ({ type: "event", sequence: from + index, event }))
}

function liveMessages(events: readonly LiveNotification[]) {
  const state = eventFrames(events).reduce(withFrame, LISTENING)
  return messagesFromRows(sourceOf(state).rows)
}

const userChunk = (text: string) =>
  notification({
    sessionUpdate: "user_message_chunk",
    messageId: "u1",
    content: { type: "text", text },
  })

const agentChunk = (text: string) =>
  notification({
    sessionUpdate: "agent_message_chunk",
    messageId: "a1",
    content: { type: "text", text },
  })

function render(messages: readonly ChatMessage[]): string {
  return renderToStaticMarkup(createElement(MessageListView, { messages }))
}

const MESSAGES: readonly ChatMessage[] = [
  { kind: "user", id: "m0", text: "Te paso dos fotos", attachments: ["uno.jpg", "dos.jpg"] },
  {
    kind: "agent",
    id: "m1",
    text: "Aquí tienes los copys",
    streaming: false,
    work: null,
    workOpen: false,
    steps: [],
  },
  { kind: "user", id: "m2", text: "Hazlo más corto", attachments: [] },
  { kind: "typing", id: "m3", text: "Redactando…" },
]

describe("MessageListView", () => {
  it("renders the messages in order, as user and assistant", () => {
    const html = render(MESSAGES)
    const positions = ["Te paso dos fotos", "Aquí tienes los copys", "Hazlo más corto"].map(
      (text) => html.indexOf(text),
    )
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((x, y) => x - y))
    expect(html).toContain("is-user")
    expect(html).toContain("is-assistant")
    expect(html).toContain('role="log"')
  })

  it("renders one chip per attachment with its file name and a Lucide icon", () => {
    const html = render(MESSAGES)
    expect(html.match(/data-slot-name="attachment"/g)).toHaveLength(2)
    expect(html).toContain('title="uno.jpg"')
    expect(html).toContain("lucide-image")
  })

  it("shows the typing line with a loader", () => {
    const html = render(MESSAGES)
    expect(html).toContain('data-slot-name="typing"')
    expect(html).toContain("animate-spin")
  })

  it("renders nothing visible for an empty list", () => {
    expect(render([])).not.toContain("is-user")
    expect(render([])).not.toContain("is-assistant")
  })
})

describe("messagesFromRows", () => {
  it("shows streamed agent text as it grows, one message across chunks", () => {
    const first = liveMessages([userChunk("Hola"), agentChunk("Voy a medir")])
    expect(first).toEqual([
      { kind: "user", id: "user-message:u1", text: "Hola", attachments: [] },
      {
        kind: "agent",
        id: "assistant-message:a1",
        text: "Voy a medir",
        streaming: true,
        work: null,
        workOpen: false,
        steps: [],
      },
    ])

    const second = liveMessages([
      userChunk("Hola"),
      agentChunk("Voy a medir"),
      agentChunk(" el arranque."),
    ])
    expect(second).toHaveLength(2)
    expect(second[1]).toMatchObject({ kind: "agent", text: "Voy a medir el arranque." })
  })

  it("renders the streamed text in the list", () => {
    const html = render(liveMessages([userChunk("Hola"), agentChunk("Voy a medir el arranque.")]))
    expect(html).toContain("Hola")
    expect(html).toContain("Voy a medir el arranque.")
  })

  it("marks the agent message complete once the turn goes idle", () => {
    const messages = liveMessages([
      userChunk("Hola"),
      agentChunk("Listo."),
      notification({ sessionUpdate: "state_update", state: "idle" }),
    ])
    expect(messages[1]).toMatchObject({ kind: "agent", streaming: false })
  })

  it("shows the typing line while a user message waits for an answer", () => {
    const messages = liveMessages([userChunk("Hola")])
    expect(messages.map((message) => message.kind)).toEqual(["user", "typing"])
  })

  it("keeps one message per user and assistant row of the frozen session", () => {
    const rows = sourceOf(
      SESSION_UPDATES.map((n, index) => ({
        type: "event" as const,
        sequence: index + 1,
        event: { jsonrpc: "2.0" as const, method: n.method, params: n.params },
      })).reduce(withFrame, LISTENING),
    ).rows
    expect(rows.some((row) => row.kind === "tool-call")).toBe(true)
    const messages = messagesFromRows(rows)
    const expected = rows.filter(
      (row) => row.kind === "user-message" || row.kind === "assistant-message",
    )
    expect(messages.filter((message) => message.kind !== "typing")).toHaveLength(expected.length)
    expect(messagesFromRows([])).toEqual([])
  })
})

describe("AppLayout chat column", () => {
  function renderLayout(conversationId: string | null): string {
    return renderToStaticMarkup(
      createElement(
        ViewProvider,
        { initialView: "chat" },
        createElement(AppLayout, { initialConversationId: conversationId }),
      ),
    )
  }

  it("says it is loading, with no invented messages, until the chats arrive", () => {
    const html = renderLayout("t1")
    expect(html).toContain('data-slot-name="chat-loading"')
    expect(html).toContain("Cargando chats…")
    expect(html).not.toMatch(/is-user|is-assistant/)
    expect(html).not.toContain('data-slot-name="empty-state"')
  })

  it("shows the empty state and no messages without an active conversation", () => {
    const html = renderLayout(null)
    expect(html).toContain('data-slot-name="empty-state"')
    expect(html).not.toContain('role="log"')
  })
})
