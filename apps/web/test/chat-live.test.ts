import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import { newThreadId } from "../src/chat/composer-submit"
import { openingThreadId } from "../src/chat/live-chat"
import {
  attachSession,
  forNextThread,
  LISTENING,
  type LiveListening,
  type LiveNotification,
  listenToSession,
  liveThreadId,
  readSessionBridge,
  type SessionBridge,
  type SessionEnd,
  type SessionFollowRefusalCode,
  type SessionFrame,
  type SessionSubscribeOutcome,
  sourceOf,
  toSessionUpdate,
  withAnswer,
  withFrame,
} from "../src/chat/live-session"
import { endTimeline, reduceTimeline } from "../src/chat/model/reduce"
import type { ChatRow } from "../src/chat/model/rows"
import { EMPTY_PROVIDER_STATE } from "../src/chat/provider-state"
import { SESSION_UPDATES } from "./session-fixture"

/**
 * M4's live path, proved where it can be proved without a DOM: the frames a session pushes go
 * through the same reducer one at a time, and the source is chosen by one pure function.
 *
 * The pin this file exists for: folding the frames as they arrive must produce exactly the rows a
 * single reduce of the whole list produces. That equality is what lets the view draw a live session
 * at all — a live session never ends, so a reduce that waited for the end would draw nothing.
 *
 * Aivora has no DOM test library, so nothing here renders the window. What the view does with the
 * state is pinned on the two files that decide it (the window draws the source it is given, the hook
 * commits one state per frame), and the drawn result stays the acceptance harness's job through the
 * real Electron window.
 */

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8")

const END: SessionEnd = {
  sessionId: "acp-peer-session",
  outcome: "completed",
  reason: "turn_completed",
  detail: "session closed after 1 completed turn(s)",
}

/** The fixture's notifications as the stream carries them: the envelope, not the narrowed type. */
const AS_LIVE: LiveNotification[] = SESSION_UPDATES.map((notification) => ({
  jsonrpc: "2.0",
  method: notification.method,
  params: notification.params,
}))

/** Those envelopes as the bridge pushes them: one event frame each, numbered by delivery. */
const AS_FRAMES: readonly SessionFrame[] = AS_LIVE.map((event, index) => ({
  type: "event",
  sequence: index + 1,
  event,
}))

const END_FRAME: SessionFrame = { type: "end", end: END }

const NOISE: LiveNotification[] = [
  { jsonrpc: "2.0", method: "session/request_permission", params: { sessionId: "s" } },
  { jsonrpc: "2.0", method: "session/update" },
  { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s" } },
  { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: {} } },
]

const assistantStates = (rows: readonly ChatRow[]): string[] =>
  rows.flatMap((row) => (row.kind === "assistant-message" ? [row.state] : []))

/** A chunk from a turn of its own: the second prompt's answer, on the same stream. */
const chunkFrame = (sequence: number, messageId: string, text: string): SessionFrame => ({
  type: "event",
  sequence,
  event: {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "acp-peer-session",
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId,
        content: { type: "text", text },
      },
    },
  },
})

const idleFrame = (sequence: number): SessionFrame => ({
  type: "event",
  sequence,
  event: {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "acp-peer-session",
      update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
    },
  },
})

const fold = (frames: readonly SessionFrame[]): LiveListening => frames.reduce(withFrame, LISTENING)

describe("frames appended as they arrive equal one reduce of the whole list", () => {
  it("gives the one-shot reduce's rows, frame by frame, including the session's end", () => {
    const folded = fold([...AS_FRAMES, END_FRAME])

    // The two paths to the same rows: one update at a time as the stream pushes them, against the
    // single reduce of every notification at once. This equality is the pin.
    expect(folded.timeline.rows).toEqual(reduceTimeline(SESSION_UPDATES))
    expect(sourceOf(folded).rows).toEqual(
      endTimeline({ rows: reduceTimeline(SESSION_UPDATES) }).rows,
    )
    expect(folded.events).toBe(SESSION_UPDATES.length)
    expect(sourceOf(folded).end).toEqual(END)
    expect(sourceOf(folded).kind).toBe("live")
  })

  it("agrees with the one-shot reduce after every single frame, not only at the end", () => {
    // Every prefix is the same rows the whole-list reduce of that prefix gives: nothing is lost by
    // folding, and nothing appears early.
    AS_FRAMES.forEach((_frame, index) => {
      const folded = fold(AS_FRAMES.slice(0, index + 1))
      const oneShot = reduceTimeline(SESSION_UPDATES.slice(0, index + 1))

      expect(folded.timeline.rows, `after frame ${String(index + 1)}`).toEqual(oneShot)
      expect(folded.events).toBe(index + 1)
    })
  })

  it("keeps the session's own order and numbers the frames without a gap or a repeat", () => {
    const folded = fold(AS_FRAMES)

    const delivered = AS_FRAMES.flatMap((frame) => (frame.type === "event" ? [frame.sequence] : []))
    expect(delivered).toEqual(delivered.map((_, index) => index + 1))
    expect(new Set(delivered).size).toBe(delivered.length)
    // Every event frame counted, so a dropped frame would show up here.
    expect(folded.events).toBe(delivered.length)
  })

  it("counts an update the reducer ignores as a frame, and changes no row", () => {
    const before = fold(AS_FRAMES.slice(0, 1))
    const after = fold([
      AS_FRAMES[0] as SessionFrame,
      { type: "event", sequence: 2, event: NOISE[0] as LiveNotification },
      { type: "event", sequence: 3, event: NOISE[3] as LiveNotification },
    ])

    expect(after.timeline.rows).toEqual(before.timeline.rows)
    expect(after.events).toBe(3)
  })

  it("closes the messages a stream left streaming, the way the idle transition does", () => {
    // A stream that ends without the trailing `idle` transition: the last answer is still open.
    const withoutIdle = AS_FRAMES.slice(0, -1)

    expect(assistantStates(fold(withoutIdle).timeline.rows)).toEqual([
      "complete",
      "complete",
      "streaming",
    ])
    // While the turn is still running the open message stays open: only the end closes it.
    expect(sourceOf(fold(withoutIdle)).end).toBeNull()
    expect(assistantStates(sourceOf(fold([...withoutIdle, END_FRAME])).rows)).toEqual([
      "complete",
      "complete",
      "complete",
    ])
  })

  it("grows one row at a time while the turn runs, so the view has something to draw", () => {
    const firstChunk = chunkFrame(1, "m-live", "Hola")
    const one = fold([firstChunk])
    const two = fold([firstChunk, chunkFrame(2, "m-live", ", mundo")])

    expect(sourceOf(one).rows).toEqual([
      {
        kind: "assistant-message",
        id: "assistant-message:m-live",
        text: "Hola",
        state: "streaming",
      },
    ])
    expect(sourceOf(one).rows).not.toEqual(sourceOf(two).rows)
    expect(assistantStates(sourceOf(two).rows)).toEqual(["streaming"])
    // Every frame answers with a new state object: that is what makes the view re-render on each
    // append instead of only when the whole turn is over.
    const afterFirst = withFrame(LISTENING, firstChunk)
    const afterSecond = withFrame(afterFirst, chunkFrame(2, "m-live", ", mundo"))
    expect(afterFirst).not.toBe(LISTENING)
    expect(afterSecond).not.toBe(afterFirst)
    expect(afterSecond.timeline.rows).not.toBe(afterFirst.timeline.rows)
  })

  it("keeps a second turn in the same timeline, with no replay of the first", () => {
    const turnOne: readonly SessionFrame[] = [
      chunkFrame(1, "m1", "primero"),
      idleFrame(2),
      chunkFrame(3, "m2", "segundo"),
      idleFrame(4),
    ]
    const folded = fold(turnOne)

    expect(folded.events).toBe(4)
    expect(
      sourceOf(folded).rows.map((row) => (row.kind === "assistant-message" ? row.text : row.kind)),
    ).toEqual(["primero", "segundo"])
    expect(assistantStates(sourceOf(folded).rows)).toEqual(["complete", "complete"])
  })

  it("narrows session/update envelopes and refuses every other notification", () => {
    expect(toSessionUpdate(AS_LIVE[0] as LiveNotification)).toBeDefined()
    expect(
      toSessionUpdate({ jsonrpc: "2.0", method: "session/request_permission" }),
    ).toBeUndefined()
    expect(toSessionUpdate({ jsonrpc: "2.0", method: "session/update" })).toBeUndefined()
    expect(
      toSessionUpdate({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s" } }),
    ).toBeUndefined()
    expect(toSessionUpdate(NOISE[3] as LiveNotification)).toBeUndefined()
    // An update kind the reducer does not know is still a session update: the reducer's catch-all
    // decides what to do with it, not the envelope's adapter.
    expect(
      toSessionUpdate({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "s", update: { sessionUpdate: "something_new" } },
      }),
    ).toBeDefined()
  })
})

const NOTHING = { kind: "none", rows: [], note: null, end: null }

const refusedWith = (code: SessionFollowRefusalCode): LiveListening =>
  withAnswer(LISTENING, { ok: false, refusal: { code, message: "raw detail of the refusal" } })

describe("the source of the rows", () => {
  it("draws nothing invented while it is still asking", () => {
    expect(LISTENING.asking).toBe(true)
    expect(sourceOf(LISTENING)).toEqual(NOTHING)
  })

  it("draws nothing, without an error, when no session is running", () => {
    const listening = refusedWith("no_session_running")

    expect(sourceOf(listening)).toEqual(NOTHING)
    expect(listening.asking).toBe(false)
  })

  it("draws nothing and says why, for a person, when the follow failed", () => {
    expect(sourceOf(refusedWith("backend_unreachable"))).toEqual({
      ...NOTHING,
      note: "No se pudo conectar con el servicio de Aivora. Cierra la aplicación y vuelve a abrirla.",
    })
    expect(sourceOf(refusedWith("stream_failed"))).toEqual({
      ...NOTHING,
      note: "No se pudieron cargar tus chats. Cierra la aplicación y vuelve a abrirla.",
    })
  })

  it("draws nothing and says why when the window has no desktop bridge at all", async () => {
    const answer = await attachSession(undefined, () => undefined)

    expect(sourceOf(withAnswer(LISTENING, answer))).toEqual({
      ...NOTHING,
      note: "Esta ventana no tiene el puente de escritorio: aquí no se pueden ver tus chats.",
    })
  })

  it("draws the stream once the subscription is open — even with nothing yet", () => {
    const subscribed = withAnswer(LISTENING, { ok: true })

    expect(sourceOf(subscribed).kind).toBe("live")
    expect(sourceOf(subscribed).rows).toEqual([])
    expect(sourceOf(subscribed).end).toBeNull()
  })

  it("keeps the rows already delivered, and says why for a person, when the stream breaks", () => {
    const broken = withFrame(fold(AS_FRAMES.slice(0, 2)), {
      type: "refusal",
      refusal: { code: "stream_failed", message: "the session stream failed while it was read" },
    })
    const source = sourceOf(broken)

    expect(source.kind).toBe("live")
    expect(source.rows).toEqual(fold(AS_FRAMES.slice(0, 2)).timeline.rows)
    expect(source.note).toBe(
      "No se pudieron cargar tus chats. Cierra la aplicación y vuelve a abrirla.",
    )
  })

  it("replaces the conversation and drops the refusal when the stream comes back", () => {
    const refusal = { code: "stream_failed", message: "gone" } as const
    const state = {
      ...EMPTY_PROVIDER_STATE,
      runOrder: ["run-1"],
      runs: { "run-1": { id: "run-1", status: "interrupted", startedAt: null, endedAt: null } },
    } as unknown as LiveListening["provider"]
    const drawn = withFrame(LISTENING, { type: "provider-snapshot", state })
    const back = withFrame(withFrame(drawn, { type: "refusal", refusal }), {
      type: "provider-snapshot",
      state,
    })
    expect(back).toEqual(drawn)

    const empty = withFrame(
      withFrame(withAnswer(LISTENING, { ok: true }), { type: "refusal", refusal }),
      { type: "threads", threads: [] },
    )
    expect(sourceOf(empty)).toMatchObject({ kind: "live", note: null })
  })

  it("does not let a late refusal replace what the stream already drew", () => {
    const refused = withAnswer(fold(AS_FRAMES), {
      ok: false,
      refusal: { code: "stream_failed", message: "the follow could not be asked for" },
    })

    expect(sourceOf(refused).kind).toBe("live")
    expect(sourceOf(refused).note).toBeNull()
  })
})

describe("the window's bridge, read structurally", () => {
  it("accepts exactly one follow and one stop, and nothing beside them", async () => {
    const follow = async () => ({
      ok: false,
      refusal: { code: "no_session_running", message: "s" },
    })
    const stop = async () => undefined

    expect(readSessionBridge(undefined)).toBeUndefined()
    expect(readSessionBridge({})).toBeUndefined()
    expect(readSessionBridge({ session: {} })).toBeUndefined()
    expect(readSessionBridge({ session: { follow } })).toBeUndefined()
    expect(readSessionBridge({ session: { stop } })).toBeUndefined()
    expect(readSessionBridge({ session: { follow: "no", stop } })).toBeUndefined()

    const bridged = readSessionBridge({ session: { follow, stop, send: () => undefined } })
    expect(bridged === undefined ? [] : Object.keys(bridged)).toEqual(["follow", "stop"])
    await expect(bridged?.stop()).resolves.toBeUndefined()
  })

  it("hands back what main answered, once", async () => {
    const asked: number[] = []
    const answer: SessionSubscribeOutcome = { ok: true }
    const bridge = {
      follow: async () => {
        asked.push(1)
        return answer
      },
      stop: async () => undefined,
    }

    await expect(attachSession(bridge, () => undefined)).resolves.toEqual(answer)
    expect(asked).toHaveLength(1)
  })

  it("answers a window without the bridge with a legible fallback", async () => {
    const answer = await attachSession(undefined, () => undefined)

    expect(answer.ok).toBe(false)
    expect(answer).toMatchObject({ bridgeMissing: true })
    expect(answer.ok === false && "message" in answer ? answer.message : "").toContain(
      "puente de escritorio",
    )
  })

  it("turns a follow that throws into a refusal instead of an unhandled rejection", async () => {
    const bridge = {
      follow: async () => {
        throw new Error("ipc channel closed")
      },
      stop: async () => undefined,
    }
    const answer = await attachSession(bridge, () => undefined)

    expect(answer.ok).toBe(false)
    expect(answer.ok === false && "refusal" in answer ? answer.refusal.code : "").toBe(
      "stream_failed",
    )
    expect(answer.ok === false && "refusal" in answer ? answer.refusal.message : "").toContain(
      "ipc channel closed",
    )
  })
})

/** A bridge whose frames the test pushes, in the order it chooses. */
function scriptedBridge() {
  let deliver: ((frame: SessionFrame) => void) | undefined
  let stopped = 0
  const bridge = {
    follow: async (onFrame: (frame: SessionFrame) => void) => {
      deliver = onFrame
      return { ok: true } as SessionSubscribeOutcome
    },
    stop: async () => {
      stopped += 1
    },
  }
  return {
    bridge,
    push: (frame: SessionFrame) => deliver?.(frame),
    stopped: () => stopped,
    listening: () => deliver !== undefined,
  }
}

/** The view's state setter, as a recorder: one commit per append, exactly like React's. */
function recorder() {
  const commits: LiveListening[] = []
  let current = LISTENING
  return {
    commit: (update: (state: LiveListening) => LiveListening) => {
      current = update(current)
      commits.push(current)
    },
    current: () => current,
    commits: () => commits,
  }
}

/** Lets the pending promise callbacks run; nothing here is a timer the view depends on. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the view re-renders on each append", () => {
  it("commits once per frame, in arrival order, and once for the answer", async () => {
    const scripted = scriptedBridge()
    const view = recorder()

    const release = listenToSession(scripted.bridge, view.commit)
    expect(scripted.listening()).toBe(true)

    scripted.push(AS_FRAMES[0] as SessionFrame)
    scripted.push(AS_FRAMES[1] as SessionFrame)
    scripted.push(AS_FRAMES[2] as SessionFrame)
    await settle()

    // Three frames, three commits, and the answer's own: the view saw every append.
    expect(view.commits()).toHaveLength(4)
    expect(view.commits()[0]?.events).toBe(1)
    expect(view.commits()[1]?.events).toBe(2)
    expect(view.commits()[2]?.events).toBe(3)
    expect(new Set(view.commits()).size).toBe(4)

    // And folding those commits is the one-shot reduce, as above.
    expect(view.current().timeline.rows).toEqual(reduceTimeline(SESSION_UPDATES.slice(0, 3)))

    release()
    expect(scripted.stopped()).toBe(1)
  })

  it("draws frames pushed before the subscribe answered, without losing them", async () => {
    const scripted = scriptedBridge()
    const view = recorder()

    const release = listenToSession(scripted.bridge, view.commit)
    // A frame that wins the race with the answer is drawn; the answer must not undo it.
    scripted.push(AS_FRAMES[0] as SessionFrame)
    await settle()

    expect(sourceOf(view.current()).kind).toBe("live")
    expect(view.current().events).toBe(1)
    expect(view.current().asking).toBe(false)

    release()
  })

  it("stops drawing the moment the view is released", async () => {
    const scripted = scriptedBridge()
    const view = recorder()

    const release = listenToSession(scripted.bridge, view.commit)
    scripted.push(AS_FRAMES[0] as SessionFrame)
    await settle()
    const drawn = view.commits().length

    release()
    scripted.push(AS_FRAMES[1] as SessionFrame)
    await settle()

    expect(view.commits()).toHaveLength(drawn)
    expect(scripted.stopped()).toBe(1)
  })
})

describe("changing conversation", () => {
  it("follows the thread it is given and starts it blank, still live", async () => {
    const asked: unknown[] = []
    const bridge: SessionBridge = {
      follow: async (_onFrame, threadId) => {
        asked.push(threadId)
        return { ok: true }
      },
      stop: async () => undefined,
    }
    listenToSession(bridge, () => undefined, "new-1")
    await settle()
    expect(asked).toEqual(["new-1"])

    const threads = [{ id: "main" }] as unknown as NonNullable<LiveListening["threads"]>
    const next = forNextThread({ ...fold(AS_FRAMES), threads })
    expect(sourceOf(next)).toMatchObject({ kind: "live", rows: [] })
    expect(next.threads).toBe(threads)
    expect(forNextThread(LISTENING)).toBe(LISTENING)
  })

  it("maps what the window has open to a thread of the backend", () => {
    expect(liveThreadId(null)).toBe("new")
    expect(liveThreadId(newThreadId(5))).toBe("new-5")
    expect(liveThreadId("t1")).toBe("main")
    const live = { source: sourceOf(withAnswer(LISTENING, { ok: true })), asking: false }
    const threads = [{ id: "new-7" }] as unknown as NonNullable<LiveListening["threads"]>
    expect(openingThreadId("t1", { ...live, threads })).toBe("new-7")
    expect(openingThreadId("t1", { ...live, threads: undefined })).toBe("t1")
    expect(openingThreadId("main", { ...live, threads })).toBe("main")
    expect(openingThreadId(null, { ...live, threads })).toBeNull()
  })

  it("opens a new chat when there is none, and waits only while it is asking", () => {
    const live = { source: sourceOf(withAnswer(LISTENING, { ok: true })), asking: false }
    const archived = [{ id: "main", archivedAt: "2026-01-01" }] as unknown as NonNullable<
      LiveListening["threads"]
    >
    expect(openingThreadId("t1", { ...live, threads: [] })).toBeNull()
    expect(openingThreadId("t1", { ...live, threads: archived })).toBeNull()

    const none = sourceOf(LISTENING)
    expect(openingThreadId("t1", { source: none, asking: true })).toBe("t1")
    expect(openingThreadId("t1", { source: none, asking: false })).toBeNull()
    expect(openingThreadId("new-7", { source: none, asking: false })).toBe("new-7")
  })
})

describe("the view draws the source it is given", () => {
  it("hands every frame to the state setter, and releases the subscription on unmount", async () => {
    const live = await read("../src/chat/live-session.ts")

    expect(live).toContain("export function useChatSession(threadId: string): ChatSessionState")
    expect(live).toContain("      listenToSession(")
    expect(live).toContain("    [threadId],\n  )")
    expect(live).toContain("commit((previous) => withFrame(previous, frame))")
    expect(live).toContain("bridge?.stop()")
  })

  it("falls back without an error dialog", async () => {
    const live = await read("../src/chat/live-session.ts")

    expect(live).not.toContain("Dialog")
  })
})
