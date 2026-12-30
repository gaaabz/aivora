import { describe, expect, it } from "vitest"
import { createBridge } from "../src/bridge.ts"
import {
  BACKEND_CONFIG_CHANNEL,
  BROWSER_CLOSE_CHANNEL,
  BROWSER_OPEN_CHANNEL,
  BROWSER_STATUS_CHANNEL,
  SESSION_EVENTS_CHANNEL,
  SESSION_FORCE_STOP_CHANNEL,
  SESSION_INTERRUPT_CHANNEL,
  SESSION_PROMPT_CHANNEL,
  SESSION_QUEUE_CHANNEL,
  SESSION_RESPOND_CHANNEL,
  SESSION_UNSUBSCRIBE_CHANNEL,
} from "../src/channels.ts"
import type { SessionFollowFrame, SessionSubscribeOutcome } from "../src/session-follow.ts"
import type { SessionPromptOutcome } from "../src/session-prompt.ts"

/**
 * M4, the preload side: following a session is one subscription and one unsubscribe, not a channel.
 *
 * The bridge is built from an injected invoker and an injected listener, so the object the window
 * receives can be asserted as a value in Node: its keys, its frozen shape, the fixed channels the
 * new methods use, and the frames main pushes reaching the one callback the window handed over. The
 * property that matters is the same one S5 a's browser methods have — the renderer holds a closed
 * list of named requests, so it cannot name a channel, listen on one of its own, or reach a socket.
 */

/** Every name a passthrough would have to be called to exist, none of which may be exposed. */
const PASSTHROUGH_NAMES = [
  "send",
  "sendSync",
  "invoke",
  "on",
  "once",
  "postMessage",
  "require",
  "ipcRenderer",
] as const

const OPEN: SessionSubscribeOutcome = { ok: true }

const NO_SESSION: SessionSubscribeOutcome = {
  ok: false,
  refusal: {
    code: "no_session_running",
    message: "no session is running: the backend serves no session event stream",
  },
}

const PROMPT_REFUSAL: SessionPromptOutcome = {
  ok: false,
  refusal: {
    code: "no_session_running",
    message: "no session is running: the backend was started with no agent command",
  },
}

const FRAME: SessionFollowFrame = {
  type: "event",
  sequence: 1,
  event: {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s", update: { sessionUpdate: "state_update", state: "running" } },
  },
}

/** A listener a test can push through, and the channels it was handed. */
function testListener() {
  const channels: string[] = []
  const handlers = new Map<string, (payload: unknown) => void>()
  const unreleased: string[] = []
  return {
    channels,
    unreleased,
    listen: (channel: string, handler: (payload: unknown) => void) => {
      channels.push(channel)
      handlers.set(channel, handler)
      return () => {
        handlers.delete(channel)
        unreleased.push(channel)
      }
    },
    push: (payload: unknown) => {
      for (const handler of handlers.values()) handler(payload)
    },
    listening: () => handlers.size,
  }
}

describe("the window's one way to follow a session", () => {
  it("exposes exactly the session methods and no generic send", () => {
    const bridge = createBridge(async () => undefined)

    expect(Object.keys(bridge).sort()).toEqual([
      "appUpdate",
      "backgroundSettings",
      "browser",
      "changeAppUpdate",
      "changeBackgroundSettings",
      "changeLote",
      "changeMemory",
      "changeProviderSetup",
      "changePublication",
      "changeRemote",
      "changeTask",
      "changeVault",
      "changeVideoSuite",
      "chooseFolder",
      "clientFolder",
      "fillClientFolder",
      "getBackendConfig",
      "getProviderSettings",
      "listClients",
      "listLotes",
      "listProviders",
      "listPublications",
      "listTasks",
      "listVault",
      "memoryEntries",
      "memoryStatus",
      "onAppUpdate",
      "openClientFolder",
      "providerSetup",
      "readMedia",
      "refreshProviders",
      "remoteStatus",
      "saveClient",
      "session",
      "setObsidianFolder",
      "setProviderSettings",
      "videoStatus",
    ])
    expect(Object.keys(bridge.session).sort()).toEqual([
      "archive",
      "follow",
      "forceStop",
      "interrupt",
      "prompt",
      "queue",
      "remove",
      "respond",
      "reveal",
      "stop",
    ])
    expect(Object.isFrozen(bridge.session)).toBe(true)

    const exposed: Record<string, unknown> = { ...bridge, ...bridge.browser, ...bridge.session }
    for (const name of PASSTHROUGH_NAMES) {
      expect(name in bridge.session, `bridge.session.${name}`).toBe(false)
      expect(name in exposed, name).toBe(false)
    }
  })

  it("routes follow to the subscription channel, with no argument from the renderer", async () => {
    const calls: { channel: string; args: unknown[] }[] = []
    const listener = testListener()
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return OPEN
    }, listener.listen)

    await expect(bridge.session.follow(() => undefined)).resolves.toEqual(OPEN)
    // A caller cannot widen the request: no arguments reach main and no channel is passed on.
    expect(calls).toEqual([{ channel: SESSION_EVENTS_CHANNEL, args: [] }])
    expect(calls[0]?.channel).toBe("aivora:session-events")
    expect(listener.channels).toEqual([SESSION_EVENTS_CHANNEL])
  })

  it("asks for one conversation and drops what is left of another", async () => {
    const calls: unknown[][] = []
    const listener = testListener()
    const bridge = createBridge(async (channel, ...args) => {
      calls.push([channel, ...args])
      return OPEN
    }, listener.listen)
    const heard: SessionFollowFrame[] = []
    await bridge.session.follow((frame) => {
      heard.push(frame)
    }, "new-1")
    listener.push({ ...FRAME, threadId: "main" } as SessionFollowFrame)
    expect(heard).toEqual([])
    listener.push({ ...FRAME, threadId: "new-1" } as SessionFollowFrame)
    expect(heard).toHaveLength(1)
    expect(calls).toEqual([[SESSION_EVENTS_CHANNEL, "new-1"]])
  })

  it("hands every frame main pushes to the one callback, in the order they arrived", async () => {
    const listener = testListener()
    const bridge = createBridge(async () => OPEN, listener.listen)
    const heard: SessionFollowFrame[] = []

    await bridge.session.follow((frame) => {
      heard.push(frame)
    })

    listener.push(FRAME)
    listener.push({
      type: "end",
      end: { sessionId: "s", outcome: "completed", reason: "turn_completed", detail: "done" },
    })
    listener.push({ type: "refusal", refusal: { code: "stream_failed", message: "it broke" } })

    expect(heard.map((frame) => frame.type)).toEqual(["event", "end", "refusal"])
    expect(heard[0]).toEqual(FRAME)
  })

  it("stops listening first, then asks main to close the stream", async () => {
    const calls: string[] = []
    const listener = testListener()
    const bridge = createBridge(async (channel) => {
      calls.push(channel)
      return OPEN
    }, listener.listen)
    const heard: SessionFollowFrame[] = []
    await bridge.session.follow((frame) => {
      heard.push(frame)
    })

    await bridge.session.stop()

    expect(listener.unreleased).toEqual([SESSION_EVENTS_CHANNEL])
    expect(listener.listening()).toBe(0)
    // Main is told, on the one channel that ends it, after this side stopped hearing.
    expect(calls).toEqual([SESSION_EVENTS_CHANNEL, SESSION_UNSUBSCRIBE_CHANNEL])
    // A frame main raced with the unsubscribe is never drawn: nothing is listening any more.
    listener.push(FRAME)
    expect(heard).toEqual([])
  })

  it("replaces the previous subscription instead of drawing the same stream twice", async () => {
    const listener = testListener()
    let subscribed = 0
    const bridge = createBridge(async () => {
      subscribed += 1
      return OPEN
    }, listener.listen)
    const first: SessionFollowFrame[] = []
    const second: SessionFollowFrame[] = []

    await bridge.session.follow((frame) => {
      first.push(frame)
    })
    await bridge.session.follow((frame) => {
      second.push(frame)
    })

    expect(subscribed).toBe(2)
    expect(listener.unreleased).toEqual([SESSION_EVENTS_CHANNEL])
    expect(listener.listening()).toBe(1)

    listener.push(FRAME)
    expect(first).toEqual([])
    expect(second).toEqual([FRAME])
  })

  it("answers a follow it cannot hand frames to with a refusal instead of a throw", async () => {
    const listener = testListener()
    const bridge = createBridge(async () => OPEN, listener.listen)

    // The renderer's mistake never becomes a request: nothing was asked of main.
    await expect(bridge.session.follow(undefined as never)).resolves.toMatchObject({
      ok: false,
      refusal: { code: "stream_failed" },
    })
    expect(listener.channels).toEqual([])
  })

  it("turns a channel that closed into a refusal, and releases the listener it took", async () => {
    const listener = testListener()
    const bridge = createBridge(async () => {
      throw new Error("ipc channel closed")
    }, listener.listen)

    const answer = await bridge.session.follow(() => undefined)

    expect(answer).toMatchObject({
      ok: false,
      refusal: { code: "stream_failed", message: expect.stringContaining("ipc channel closed") },
    })
    expect(listener.listening()).toBe(0)
  })

  it("keeps every channel it uses a fixed name of this app", async () => {
    const calls: string[] = []
    const bridge = createBridge(async (channel) => {
      calls.push(channel)
      return channel === SESSION_PROMPT_CHANNEL ? PROMPT_REFUSAL : NO_SESSION
    }, testListener().listen)

    await bridge.getBackendConfig()
    await bridge.browser.open("http://127.0.0.1:4401/")
    await bridge.browser.status()
    await bridge.browser.close()
    await bridge.session.follow(() => undefined)
    await bridge.session.stop()
    await bridge.session.prompt("hello agent")
    await bridge.session.interrupt()
    await bridge.session.forceStop()
    await bridge.session.queue({ action: "resume" })
    await bridge.session.respond({ requestId: "q1", decision: "accept" })

    expect([...new Set(calls)].sort()).toEqual(
      [
        BACKEND_CONFIG_CHANNEL,
        BROWSER_CLOSE_CHANNEL,
        BROWSER_OPEN_CHANNEL,
        BROWSER_STATUS_CHANNEL,
        SESSION_EVENTS_CHANNEL,
        SESSION_FORCE_STOP_CHANNEL,
        SESSION_INTERRUPT_CHANNEL,
        SESSION_PROMPT_CHANNEL,
        SESSION_QUEUE_CHANNEL,
        SESSION_RESPOND_CHANNEL,
        SESSION_UNSUBSCRIBE_CHANNEL,
      ].sort(),
    )
    for (const channel of calls) expect(channel.startsWith("aivora:")).toBe(true)
  })

  it("routes prompt to its one channel with the text as the only argument", async () => {
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return PROMPT_REFUSAL
    })

    await expect(bridge.session.prompt("hello agent")).resolves.toEqual(PROMPT_REFUSAL)
    // The renderer names no session, no route and no channel: one text, one fixed channel.
    expect(calls).toEqual([{ channel: SESSION_PROMPT_CHANNEL, args: ["hello agent"] }])
    expect(calls[0]?.channel).toBe("aivora:session-prompt")
  })

  it("uses the four fixed names for the new requests", async () => {
    expect([
      SESSION_INTERRUPT_CHANNEL,
      SESSION_FORCE_STOP_CHANNEL,
      SESSION_QUEUE_CHANNEL,
      SESSION_RESPOND_CHANNEL,
    ]).toEqual([
      "aivora:session-interrupt",
      "aivora:session-force-stop",
      "aivora:session-queue",
      "aivora:session-respond",
    ])
  })

  it("carries each new request on its own channel with only its own argument", async () => {
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return { ok: true }
    })
    const command = { action: "edit", runId: "r1", text: "t" } as const
    const answer = { requestId: "q1", answers: { a: "x" } }
    const options = { dispatch: "steer" } as const

    await bridge.session.interrupt()
    await bridge.session.forceStop()
    await bridge.session.queue(command)
    await bridge.session.respond(answer)
    await bridge.session.prompt("hi", undefined, options)

    expect(calls).toEqual([
      { channel: SESSION_INTERRUPT_CHANNEL, args: [] },
      { channel: SESSION_FORCE_STOP_CHANNEL, args: [] },
      { channel: SESSION_QUEUE_CHANNEL, args: [command] },
      { channel: SESSION_RESPOND_CHANNEL, args: [answer] },
      { channel: SESSION_PROMPT_CHANNEL, args: ["hi", [], options] },
    ])
  })

  it("hands back a completed turn unchanged", async () => {
    const turned: SessionPromptOutcome = {
      ok: true,
      stopReason: "end_turn",
      usage: { tokens: 120, costUsd: 0 },
    }
    const bridge = createBridge(async (channel) =>
      channel === SESSION_PROMPT_CHANNEL ? turned : NO_SESSION,
    )

    await expect(bridge.session.prompt("hello agent")).resolves.toEqual(turned)
  })

  it("passes valid attachments to the one channel as the second argument, unchanged", async () => {
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return PROMPT_REFUSAL
    })
    const attachments = [
      { name: "shot.png", mimeType: "image/png", data: "aGVsbG8=" },
      { name: "notes.md", mimeType: "text/markdown", data: "IyBoaQ==" },
    ] as const

    await expect(bridge.session.prompt("look", attachments)).resolves.toEqual(PROMPT_REFUSAL)

    expect(calls).toEqual([{ channel: SESSION_PROMPT_CHANNEL, args: ["look", attachments] }])
  })

  it("sends only the text when the attachments are empty or omitted", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (_channel, ...args) => {
      calls.push(args)
      return PROMPT_REFUSAL
    })

    await bridge.session.prompt("hello", [])
    await bridge.session.prompt("hello")

    expect(calls).toEqual([["hello"], ["hello"]])
  })

  it.each([
    [
      "a disallowed type",
      [{ name: "a.exe", mimeType: "application/x-msdownload", data: "aGVsbG8=" }],
    ],
    ["a blank name", [{ name: " ", mimeType: "image/png", data: "aGVsbG8=" }]],
    ["invalid base64", [{ name: "a.png", mimeType: "image/png", data: "not base64!" }]],
    [
      "an oversized file",
      [
        {
          name: "a.png",
          mimeType: "image/png",
          data: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64"),
        },
      ],
    ],
    [
      "more than ten files",
      Array.from({ length: 11 }, () => ({
        name: "a.png",
        mimeType: "image/png",
        data: "aGVsbG8=",
      })),
    ],
    ["a non-array", "nope"],
  ])("rejects %s with an Error and never invokes", async (_label, attachments) => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
      return PROMPT_REFUSAL
    })

    await expect(bridge.session.prompt("hello", attachments as never)).rejects.toThrowError(
      /attachment/i,
    )

    expect(calls).toEqual([])
  })
})
