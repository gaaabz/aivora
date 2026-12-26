import type { ItemStatus, ProviderEvent, RunStatus, TurnItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { messageTimeLabel } from "../src/chat/message-time"
import { projectProviderRows, workingSince } from "../src/chat/provider-rows"
import { reduceProviderEvents } from "../src/chat/provider-state"
import { ProviderTimeline } from "../src/chat/timeline/provider-timeline"
import { elapsedLabel, WorkingRow } from "../src/chat/working-row"
import { ASK_REQUEST } from "./ask-fixture"
import {
  STREAMING_TEXT_DONE_EVENTS,
  STREAMING_TEXT_EVENTS,
  THINKING_EVENTS,
} from "./provider-events-fixture"

const SENT = "2026-12-23T10:00:00.000Z"

function since(events: readonly ProviderEvent[], sendingAt?: string): string | null {
  return workingSince(reduceProviderEvents(events), sendingAt)
}

function run(status: RunStatus, seq = 1): ProviderEvent {
  return { seq, type: "run.updated", run: { id: "r", status, updatedAt: SENT } }
}

function tool(status: ItemStatus, seq = 2): ProviderEvent {
  const item: TurnItem = {
    id: "t",
    runId: "r",
    ordinal: 1,
    status,
    startedAt: SENT,
    completedAt: null,
    updatedAt: SENT,
    type: "command_execution",
    command: "ls",
  }
  return { seq, type: "item.upserted", item }
}

describe("the working state of the chat", () => {
  it("shows from the send until there is something to see", () => {
    expect(since([], SENT)).toBe(SENT)
    expect(since([])).toBeNull()
    expect(since([run("starting")])).toBe(SENT)
    expect(since(STREAMING_TEXT_EVENTS.slice(0, 3))).not.toBeNull()
    expect(since(STREAMING_TEXT_EVENTS)).toBeNull()
  })

  it("comes back between steps and goes away with the end of the run", () => {
    expect(since([run("running"), tool("running")])).toBeNull()
    expect(since([run("running"), tool("running"), tool("completed", 3)])).toBe(SENT)
    for (const status of ["completed", "failed", "interrupted", "cancelled"] as const) {
      expect(since([run("running"), run(status, 2)])).toBeNull()
    }
  })

  it("is not repeated with a reasoning block nor while the agent waits for the person", () => {
    expect(since(THINKING_EVENTS)).toBeNull()
    expect(since([run("waiting")])).toBeNull()
    const item = { ...ASK_REQUEST, runId: "r", status: "waiting" as const }
    expect(since([run("running"), { seq: 2, type: "item.upserted", item }])).toBeNull()
  })

  it("counts without being announced", () => {
    expect(elapsedLabel(SENT, Date.parse(SENT) + 2_900)).toBe("2 s")
    expect(elapsedLabel(SENT, Date.parse(SENT) - 500)).toBe("0 s")
    expect(elapsedLabel(SENT, Date.parse(SENT) + 65_000)).toBe("1 m 5 s")
    const html = renderToStaticMarkup(createElement(WorkingRow, { since: SENT }))
    expect(html).toContain("Trabajando durante")
    expect(html).toContain("Pensando")
    expect(html).toContain('aria-live="off"')
  })
})

describe("the time of the messages", () => {
  const now = new Date(2026, 11, 23, 18, 0)
  const label = (...date: [number, number, number]) =>
    messageTimeLabel(new Date(...date, 9, 5).toISOString(), now)

  it("shows the time, and the date on another day", () => {
    expect(label(2026, 11, 23)).toBe("09:05")
    expect(label(2026, 11, 22)).toBe("ayer a las 09:05")
    expect(label(2026, 10, 3)).toBe("3/11 09:05")
    expect(label(2025, 10, 3)).toBe("3/11/2025 09:05")
    expect(messageTimeLabel("nope", now)).toBe("")
  })

  const times = (events: readonly ProviderEvent[]) =>
    renderToStaticMarkup(
      createElement(ProviderTimeline, { rows: projectProviderRows(reduceProviderEvents(events)) }),
    ).split("<time ").length - 1

  it("is on the message of the person and on the finished answer", () => {
    expect(times(STREAMING_TEXT_EVENTS)).toBe(1)
    expect(times(STREAMING_TEXT_DONE_EVENTS)).toBe(2)
  })

  it("shows nothing when the saved message has no time", () => {
    const untimed = STREAMING_TEXT_DONE_EVENTS.map((event) =>
      event.type === "item.upserted"
        ? { ...event, item: { ...event.item, startedAt: null } }
        : event,
    )
    expect(times(untimed)).toBe(0)
  })
})
