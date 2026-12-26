import type { ProviderEvent, TurnItem } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import {
  applyProviderEvent,
  EMPTY_PROVIDER_STATE,
  formatDuration,
  reduceProviderEvents,
  replaceWithSnapshot,
} from "../src/chat/provider-state"

const base = {
  runId: "run-1",
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
}

function assistant(id: string, ordinal: number, text: string, streaming: boolean): TurnItem {
  return { ...base, id, ordinal, type: "assistant_message", status: "running", text, streaming }
}

describe("applyProviderEvent", () => {
  it("concatenates deltas onto the upserted item", () => {
    const state = reduceProviderEvents([
      { seq: 1, type: "item.upserted", item: assistant("a", 1, "", true) },
      { seq: 2, type: "item.delta", itemId: "a", delta: "Hola" },
      { seq: 3, type: "item.delta", itemId: "a", delta: ", " },
      { seq: 4, type: "item.delta", itemId: "a", delta: "mundo" },
    ])
    expect(state.items).toHaveLength(1)
    expect(state.items[0]).toMatchObject({ text: "Hola, mundo" })
    expect(state.lastSeq).toBe(4)
  })

  it("settles a streamed message from the closing upsert and the terminal run update", () => {
    const state = reduceProviderEvents([
      { seq: 1, type: "item.upserted", item: assistant("a", 1, "", true) },
      { seq: 2, type: "item.delta", itemId: "a", delta: "Hel" },
      { seq: 3, type: "item.delta", itemId: "a", delta: "lo" },
      { seq: 4, type: "item.upserted", item: assistant("a", 1, "Hello", false) },
      {
        seq: 5,
        type: "run.updated",
        run: { id: "run-1", status: "completed", updatedAt: "2026-01-01T00:01:00.000Z" },
      },
    ])
    expect(state.items).toHaveLength(1)
    expect(state.items[0]).toMatchObject({ text: "Hello", streaming: false })
    expect(state.runs["run-1"]).toMatchObject({
      status: "completed",
      endedAt: "2026-01-01T00:01:00.000Z",
    })
  })

  it("replaces the whole item on upsert and keeps items ordered by ordinal", () => {
    const state = reduceProviderEvents([
      { seq: 1, type: "item.upserted", item: assistant("b", 2, "segundo", true) },
      { seq: 2, type: "item.upserted", item: assistant("a", 1, "primero", true) },
      { seq: 3, type: "item.upserted", item: assistant("b", 2, "final", false) },
    ])
    expect(state.items.map((item) => item.id)).toEqual(["a", "b"])
    expect(state.items[1]).toMatchObject({ text: "final", streaming: false })
  })

  it("ignores events whose seq was already seen", () => {
    const events: ProviderEvent[] = [
      { seq: 1, type: "item.upserted", item: assistant("a", 1, "", true) },
      { seq: 2, type: "item.delta", itemId: "a", delta: "Hola" },
    ]
    const state = reduceProviderEvents(events)
    const replayed = events.reduce(applyProviderEvent, state)
    expect(replayed).toBe(state)
  })

  it("drops a delta for an unknown item", () => {
    const state = reduceProviderEvents([
      { seq: 1, type: "item.upserted", item: assistant("a", 1, "Hola", true) },
    ])
    const next = applyProviderEvent(state, {
      seq: 2,
      type: "item.delta",
      itemId: "ghost",
      delta: "x",
    })
    expect(next.items).toEqual(state.items)
    expect(next.lastSeq).toBe(2)
  })

  it("tracks the run start and end from run updates", () => {
    const state = reduceProviderEvents([
      {
        seq: 1,
        type: "run.updated",
        run: { id: "run-1", status: "running", updatedAt: "2026-01-01T00:00:00.000Z" },
      },
      {
        seq: 2,
        type: "run.updated",
        run: { id: "run-1", status: "completed", updatedAt: "2026-01-01T00:01:05.000Z" },
      },
    ])
    expect(state.runs["run-1"]).toMatchObject({
      status: "completed",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:01:05.000Z",
    })
    expect(state.runOrder).toEqual(["run-1"])
  })

  it("keeps the run provider from run updates, preserving it when a later update omits it", () => {
    const state = reduceProviderEvents([
      {
        seq: 1,
        type: "run.updated",
        run: {
          id: "run-a",
          status: "completed",
          updatedAt: "2026-01-01T00:00:00.000Z",
          providerId: "claude",
          instanceId: "claude",
        },
      },
      {
        seq: 2,
        type: "run.updated",
        run: {
          id: "run-b",
          status: "running",
          updatedAt: "2026-01-01T00:01:00.000Z",
          providerId: "codex",
          instanceId: "codex_work",
        },
      },
      {
        seq: 3,
        type: "run.updated",
        run: { id: "run-b", status: "completed", updatedAt: "2026-01-01T00:02:00.000Z" },
      },
    ])
    expect(state.runs["run-a"]).toMatchObject({ providerId: "claude", instanceId: "claude" })
    expect(state.runs["run-b"]).toMatchObject({ providerId: "codex", instanceId: "codex_work" })
  })

  it("records requests, usage and limits", () => {
    const state = reduceProviderEvents([
      { seq: 1, type: "request.resolved", requestId: "r1", resolution: "resolved" },
      { seq: 2, type: "usage.updated", usage: { usedTokens: 10 } },
      { seq: 3, type: "limits.updated", limits: [{ label: "5h", status: "allowed" }] },
    ])
    expect(state.requests).toEqual({ r1: "resolved" })
    expect(state.usage).toEqual({ usedTokens: 10 })
    expect(state.limits).toEqual([{ label: "5h", status: "allowed" }])
  })
})

describe("replaceWithSnapshot", () => {
  it("replaces the state with the snapshot", () => {
    const state = reduceProviderEvents([
      { seq: 1, type: "item.upserted", item: assistant("a", 1, "viejo", false) },
    ])
    const snapshot = reduceProviderEvents([
      { seq: 9, type: "item.upserted", item: assistant("z", 1, "nuevo", false) },
    ])
    const next = replaceWithSnapshot(state, snapshot)
    expect(next).toEqual(snapshot)
    expect(next.items.map((item) => item.id)).toEqual(["z"])
  })

  it("keeps the empty state as the starting point", () => {
    expect(EMPTY_PROVIDER_STATE.lastSeq).toBe(-1)
  })
})

describe("formatDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatDuration(12_000)).toBe("12 s")
    expect(formatDuration(65_000)).toBe("1 m 5 s")
    expect(formatDuration(120_000)).toBe("2 m")
    expect(formatDuration(3_725_000)).toBe("1 h 2 m 5 s")
    expect(formatDuration(400)).toBe("1 s")
  })
})
