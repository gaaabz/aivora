import { describe, expect, it } from "vitest"
import {
  LISTENING,
  type LiveListening,
  providerRowsOf,
  type SessionFrame,
  sourceOf,
  withFrame,
} from "../src/chat/live-session"
import { reduceProviderEvents } from "../src/chat/provider-state"
import { STREAMING_TEXT_EVENTS, WORK_GROUP_EVENTS } from "./provider-events-fixture"

const fold = (frames: readonly SessionFrame[]): LiveListening => frames.reduce(withFrame, LISTENING)

describe("provider frames", () => {
  it("folds provider events into the provider state and the live source", () => {
    const state = fold(STREAMING_TEXT_EVENTS.map((event) => ({ type: "provider-event", event })))
    expect(state.provider).toEqual(reduceProviderEvents(STREAMING_TEXT_EVENTS))
    expect(state.events).toBe(STREAMING_TEXT_EVENTS.length)
    expect(sourceOf(state).kind).toBe("live")
    expect(providerRowsOf(state).map((row) => row.kind)).toEqual([
      "provider-user",
      "provider-turn-header",
      "provider-assistant",
    ])
  })

  it("ignores replayed events after a reconnect", () => {
    const frames: SessionFrame[] = STREAMING_TEXT_EVENTS.map((event) => ({
      type: "provider-event",
      event,
    }))
    const once = fold(frames)
    const twice = frames.reduce(withFrame, once)
    expect(twice.provider).toBe(once.provider)
  })

  it("replaces the provider state with a snapshot", () => {
    const before = fold(STREAMING_TEXT_EVENTS.map((event) => ({ type: "provider-event", event })))
    const snapshot = reduceProviderEvents(WORK_GROUP_EVENTS)
    const after = withFrame(before, { type: "provider-snapshot", state: snapshot })
    expect(after.provider).toBe(snapshot)
  })
})
