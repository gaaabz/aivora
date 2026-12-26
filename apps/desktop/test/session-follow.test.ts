import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { canConnect } from "../../backend/test/lib/liveness.ts"
import { createSessionFollower, type SessionFollowFrame } from "../src/session-follow.ts"

/**
 * M4, main's side: the one connection that follows a session, and the frames it pushes.
 *
 * The renderer owns no socket, so main holds it: it sends this launch's bearer and the renderer
 * Origin to the backend's event route, reads the server-sent events in order, and hands each one to
 * its subscription as it parses. What this file drives is that whole exchange against a real
 * loopback server — the frames are bytes on a socket, not a mocked client — and what it asserts is
 * what the subscription delivered and when: a live session never ends, so a frame that only arrives
 * with the stream's end is a frame the window never saw.
 */

const TOKEN = "launch-token-for-tests-2f7a9c34"
const ORIGIN = "http://127.0.0.1:5173"

interface Recorded {
  readonly method: string
  readonly url: string
  readonly authorization: string | undefined
  readonly origin: string | undefined
  readonly accept: string | undefined
}

type Behaviour = "open" | "without_end" | "not_found" | "unauthorized"

interface FakeBackend {
  readonly port: number
  readonly requests: Recorded[]
  /** Resolves once a follower's request is connected and its response can be written to. */
  connected(): Promise<void>
  /** One `session/update` frame carrying `text`, as the backend's route writes it. */
  event(text: string, messageId?: string): void
  /** Raw bytes, for a frame split across two writes. */
  write(raw: string): void
  /** The terminal `session.end` frame, then the end of the response. */
  end(): void
  /** Sockets the fake backend still holds open: zero means main closed its side. */
  openSockets(): number
  close(): Promise<void>
}

const END_FRAME = `event: session.end\ndata: ${JSON.stringify({
  sessionId: "acp-peer-session",
  outcome: "completed",
  reason: "turn_completed",
  detail: "session closed after 1 completed turn(s)",
})}\n\n`

/** One event frame, exactly as `apps/backend/src/session-stream.ts` writes it. */
function eventFrame(sequence: number, text: string, messageId: string): string {
  return `id: ${String(sequence)}\nevent: session.event\ndata: ${JSON.stringify({
    method: "session/update",
    params: {
      sessionId: "acp-peer-session",
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId,
        content: { type: "text", text },
      },
    },
  })}\n\n`
}

/** The `idle` transition, which is what ends a turn and keeps the stream open. */
function idleFrame(sequence: number): string {
  return `id: ${String(sequence)}\nevent: session.event\ndata: ${JSON.stringify({
    method: "session/update",
    params: {
      sessionId: "acp-peer-session",
      update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
    },
  })}\n\n`
}

async function fakeBackend(behaviour: Behaviour): Promise<FakeBackend> {
  const requests: Recorded[] = []
  const sockets = new Set<Socket>()
  let response: ServerResponse | undefined
  let announce: () => void = () => {}
  const connected = new Promise<void>((resolve) => {
    announce = resolve
  })

  const server: Server = createServer((request, res) => {
    requests.push({
      method: request.method ?? "",
      url: request.url ?? "",
      authorization: request.headers.authorization,
      origin: request.headers.origin,
      accept: request.headers.accept,
    })

    if (behaviour === "not_found") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
      res.end("not found")
      return
    }
    if (behaviour === "unauthorized") {
      res.writeHead(401, { "content-type": "text/plain; charset=utf-8" })
      res.end("unauthorized")
      return
    }

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
    })
    // The headers go out before any frame: a follower has to see the stream open, not wait for the
    // first event to learn that it did.
    res.flushHeaders()
    response = res
    announce()

    if (behaviour === "without_end") {
      res.write(eventFrame(1, "only one", "m1"))
      res.end()
    }
  })

  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port

  /** A response the follower already closed takes the write and says nothing: that is the point. */
  const write = (raw: string): void => {
    const open = response
    if (open === undefined || open.writableEnded || open.destroyed) return
    open.write(raw)
  }

  return {
    port,
    requests,
    connected: () => connected,
    event: (text: string, messageId = "m1") => write(eventFrame(requests.length, text, messageId)),
    write,
    end: () => {
      write(END_FRAME)
      response?.end()
    },
    openSockets: () => sockets.size,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}

const servers: FakeBackend[] = []

async function launch(behaviour: Behaviour): Promise<FakeBackend> {
  const backend = await fakeBackend(behaviour)
  servers.push(backend)
  return backend
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((backend) => backend.close()))
})

function followerOf(port: number | undefined) {
  return createSessionFollower({
    baseUrl: () => (port === undefined ? undefined : `http://127.0.0.1:${String(port)}`),
    token: () => TOKEN,
    origin: () => ORIGIN,
  })
}

/** Collects what a subscription delivered, in delivery order. */
function recorder() {
  const frames: SessionFollowFrame[] = []
  return {
    frames,
    onFrame: (frame: SessionFollowFrame) => {
      frames.push(frame)
    },
    events: () => frames.flatMap((frame) => (frame.type === "event" ? [{ ...frame }] : [])),
    texts: () =>
      frames.flatMap((frame) => {
        if (frame.type !== "event") return []
        const params = frame.event.params as
          | { update?: { content?: { text?: string } } }
          | undefined
        const text = params?.update?.content?.text
        return text === undefined ? [] : [text]
      }),
  }
}

function subscribe(port: number | undefined) {
  const heard = recorder()
  const subscription = followerOf(port).subscribe(heard.onFrame)
  return { heard, subscription }
}

describe("main pushes every frame of a session as it arrives", () => {
  it("delivers the first turn's frames while the stream is still open, in order and without repeats", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)

    await expect(subscription.established).resolves.toEqual({ ok: true })
    expect(backend.requests).toHaveLength(1)
    expect(backend.requests[0]).toMatchObject({
      method: "GET",
      url: "/session/events",
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
      accept: "text/event-stream",
    })

    await backend.connected()
    backend.event("first")
    backend.event("second")
    backend.event("third")

    // The whole point of the fix: the frames are on the window's side before the stream ends, which
    // for a live session is never.
    await waitFor("the first turn's frames", () => heard.texts().length === 3, 5_000)
    expect(heard.texts()).toEqual(["first", "second", "third"])
    expect(heard.events().map((frame) => frame.sequence)).toEqual([1, 2, 3])

    subscription.stop()
  })

  it("keeps the same subscription across a turn boundary, and numbers it without a gap", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)
    await expect(subscription.established).resolves.toEqual({ ok: true })
    await backend.connected()

    backend.event("turn one a", "m1")
    backend.event("turn one b", "m1")
    backend.write(idleFrame(4))
    await waitFor("the first turn to be drawn", () => heard.texts().length === 2, 5_000)

    // A second prompt on the same session: same stream, same subscription, more frames.
    backend.event("turn two a", "m2")
    backend.event("turn two b", "m2")
    backend.write(idleFrame(7))
    await waitFor("the second turn to be drawn", () => heard.texts().length === 4, 5_000)

    expect(heard.texts()).toEqual(["turn one a", "turn one b", "turn two a", "turn two b"])
    // One request for both turns: the subscription survived the boundary instead of reconnecting.
    expect(backend.requests).toHaveLength(1)

    const sequences = heard.events().map((frame) => frame.sequence)
    expect(sequences).toEqual([1, 2, 3, 4, 5, 6])
    // Non-decreasing by one, no repeat and no gap: the window can prove what it drew.
    expect(sequences).toEqual(sequences.map((_, index) => index + 1))
    expect(new Set(heard.texts()).size).toBe(heard.texts().length)

    subscription.stop()
  })

  it("parses a frame that arrives split across two writes as one frame", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)
    await expect(subscription.established).resolves.toEqual({ ok: true })
    await backend.connected()

    const whole = eventFrame(1, "split across writes", "m1")
    backend.write(whole.slice(0, 24))
    await waitFor(
      "the partial write to be buffered, not read",
      () => heard.frames.length === 0,
      1_000,
    )
    backend.write(whole.slice(24))

    await waitFor("the whole frame", () => heard.texts().length === 1, 5_000)
    expect(heard.texts()).toEqual(["split across writes"])
    expect(heard.events().map((frame) => frame.sequence)).toEqual([1])

    subscription.stop()
  })

  it("stops delivering the moment the subscription is stopped", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)
    await expect(subscription.established).resolves.toEqual({ ok: true })
    await backend.connected()

    backend.event("before the stop")
    await waitFor("the frame before the stop", () => heard.texts().length === 1, 5_000)

    subscription.stop()
    backend.event("after the stop")
    await waitFor("main to give the stream back", () => backend.openSockets() === 0, 5_000)

    expect(heard.texts()).toEqual(["before the stop"])
    expect(heard.frames).toHaveLength(1)
    // Stopping twice is ordinary (a window closing asks again): the second is a no-op.
    subscription.stop()
  })

  it("closes its connection once the stream ends, so nothing is left running", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)
    await expect(subscription.established).resolves.toEqual({ ok: true })
    await backend.connected()

    backend.event("the only answer")
    backend.end()
    await waitFor("the end frame", () => heard.frames.some((f) => f.type === "end"), 5_000)

    const end = heard.frames.at(-1)
    expect(end).toEqual({
      type: "end",
      end: {
        sessionId: "acp-peer-session",
        outcome: "completed",
        reason: "turn_completed",
        detail: "session closed after 1 completed turn(s)",
      },
    })
    // The end frame is the last frame: nothing is delivered after the stream is over.
    expect(heard.frames.filter((frame) => frame.type === "end")).toHaveLength(1)
    expect(heard.texts()).toEqual(["the only answer"])

    await waitFor("main to close its socket", () => backend.openSockets() === 0, 5_000)
    expect(backend.openSockets()).toBe(0)

    await backend.close()
    expect(await canConnect(backend.port)).toBe(false)
  })
})

describe("every way the follow can fail is a legible refusal, not a silent stream", () => {
  it("refuses with no_session_running when the backend serves no session", async () => {
    const backend = await launch("not_found")

    await expect(subscribe(backend.port).subscription.established).resolves.toEqual({
      ok: false,
      refusal: { code: "no_session_running", message: expect.stringContaining("no session") },
    })
  })

  it("refuses with no_session_running before the backend has started", async () => {
    await expect(subscribe(undefined).subscription.established).resolves.toEqual({
      ok: false,
      refusal: { code: "no_session_running", message: expect.stringContaining("no session") },
    })
  })

  it("refuses with backend_unreachable when nothing is listening", async () => {
    const backend = await launch("not_found")
    await backend.close()

    await expect(subscribe(backend.port).subscription.established).resolves.toMatchObject({
      ok: false,
      refusal: { code: "backend_unreachable" },
    })
  })

  it("refuses with stream_failed when the backend rejects the credentials", async () => {
    const backend = await launch("unauthorized")

    await expect(subscribe(backend.port).subscription.established).resolves.toMatchObject({
      ok: false,
      refusal: { code: "stream_failed", message: expect.stringContaining("401") },
    })
  })

  it("refuses with stream_failed when the stream ends without a session end", async () => {
    const backend = await launch("without_end")
    const { heard, subscription } = subscribe(backend.port)

    await expect(subscription.established).resolves.toEqual({ ok: true })
    await waitFor("the refusal frame", () => heard.frames.some((f) => f.type === "refusal"), 5_000)

    expect(heard.texts()).toEqual(["only one"])
    expect(heard.frames.at(-1)).toMatchObject({
      type: "refusal",
      refusal: { code: "stream_failed", message: expect.stringContaining("session end") },
    })
  })
})

/** Polls a real condition; the deadline only bounds the wait, it is never the reason a case passes. */
async function waitFor(what: string, condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`never saw ${what} within ${timeoutMs}ms`)
}

describe("the orchestrator stream", () => {
  it("maps provider.event and provider.snapshot frames and keeps the stream open without a refusal", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)
    await expect(subscription.established).resolves.toEqual({ ok: true })
    await backend.connected()
    const event = {
      seq: 7,
      type: "run.updated",
      run: { id: "run-1", status: "running", updatedAt: "2026-01-01T00:00:00.000Z" },
    }
    const failed = {
      id: "run-0",
      status: "failed",
      updatedAt: "2026-01-01T00:00:00.000Z",
      providerId: "codex",
      instanceId: "codex_work",
      failure: { code: "boom", message: "it broke" },
    }
    const snapshot = { seq: 9, runs: [failed, event.run], items: [] }

    backend.write(
      `id: 9\nevent: provider.snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` +
        `id: 7\nevent: provider.event\ndata: ${JSON.stringify(event)}\n\n`,
    )
    await waitFor("both frames", () => heard.frames.length === 2, 5_000)

    expect(heard.frames).toEqual([
      {
        type: "provider-snapshot",
        state: {
          items: [],
          runs: {
            "run-0": {
              id: "run-0",
              status: "failed",
              startedAt: null,
              endedAt: null,
              providerId: "codex",
              instanceId: "codex_work",
              failure: failed.failure,
            },
            "run-1": { id: "run-1", status: "running", startedAt: null, endedAt: null },
          },
          runOrder: ["run-0", "run-1"],
          lastSeq: 9,
          requests: {},
          usage: null,
          limits: [],
          provider: null,
        },
      },
      { type: "provider-event", event },
    ])
    expect(heard.frames.some((frame) => frame.type === "refusal")).toBe(false)

    subscription.stop()
  })

  it("refuses a provider frame it cannot read", async () => {
    const backend = await launch("open")
    const { heard, subscription } = subscribe(backend.port)
    await expect(subscription.established).resolves.toEqual({ ok: true })
    await backend.connected()

    backend.write('event: provider.event\ndata: {"no":"seq"}\n\n')
    backend.end()
    await waitFor("the refusal", () => heard.frames.some((f) => f.type === "refusal"), 5_000)

    expect(heard.frames.some((frame) => frame.type === "provider-event")).toBe(false)
  })
})
