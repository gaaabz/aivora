import { request as httpRequest } from "node:http"
import type { AcpNotification } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { type AgentSession, startAgentSession } from "../src/agent-session.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { type BackendServer, startServer } from "../src/server.ts"
import { SESSION_EVENTS_PATH } from "../src/session-stream.ts"
import { waitUntilGone } from "./lib/liveness.ts"
import { type PeerScript, scriptedPeer, waitFor } from "./lib/scripted-peer.ts"

/**
 * M4's event stream: a live session served over the loopback channel as server-sent events.
 *
 * Every case drives the real server on an ephemeral port with a real bearer and a real scripted
 * peer behind it, and asserts on nothing but the bytes on the wire and the session's own public
 * surface (`events()`, `whenEnded()`). The wire is the point: the window must be able to follow a
 * session without reaching into the backend, so what this file reads is exactly what a client
 * would read.
 *
 * Three properties are asserted, not assumed:
 *  - the route sits behind the same bearer and Origin allowlist as every other route,
 *  - the frames arrive in the order the session recorded them, each with its own sequence id,
 *  - the stream ends when the session does, and the peer it was driving is gone by then.
 */

const TOKEN = "launch-token-for-tests-9e2b4d11"
const ORIGIN = "http://127.0.0.1:5173"
const OTHER_ORIGIN = "http://evil.example"
const AGENT = "aivora.director.agency"
const ADAPTER = "acp-scripted"
const CAPABILITY = "aivora.tool.artifact.write"

interface Frame {
  readonly id?: string
  readonly event?: string
  readonly data: string
}

/** Frames are separated by a blank line; a partial block stays buffered for the next chunk. */
function parseFrames(text: string): { readonly frames: Frame[]; readonly rest: string } {
  const blocks = text.split("\n\n")
  const rest = blocks.pop() ?? ""
  const frames: Frame[] = []
  for (const block of blocks) {
    const frame: { id?: string; event?: string; data: string } = { data: "" }
    for (const line of block.split("\n")) {
      if (line.length === 0 || line.startsWith(":")) continue
      const separator = line.indexOf(":")
      if (separator === -1) continue
      const field = line.slice(0, separator)
      const value = line.slice(separator + 1).replace(/^ /, "")
      if (field === "id") frame.id = value
      else if (field === "event") frame.event = value
      else if (field === "data")
        frame.data = frame.data.length === 0 ? value : `${frame.data}\n${value}`
    }
    frames.push(frame)
  }
  return { frames, rest }
}

interface Client {
  readonly status: number
  readonly headers: Record<string, string | string[] | undefined>
  readonly frames: Frame[]
  /** Every byte this follower has read so far, so two followers can be compared verbatim. */
  readonly wire: () => string
  /** Resolves when the server closed the response, which is what "ended cleanly" means here. */
  readonly ended: Promise<void>
  release(): void
}

function open(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<Client> {
  return new Promise((resolve, reject) => {
    const frames: Frame[] = []
    let rest = ""
    let raw = ""
    const request = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (response) => {
      let settle!: () => void
      const ended = new Promise<void>((resolveEnd) => {
        settle = resolveEnd
      })
      response.setEncoding("utf8")
      response.on("data", (chunk: string) => {
        raw += chunk
        const parsed = parseFrames(rest + chunk)
        rest = parsed.rest
        frames.push(...parsed.frames)
      })
      response.on("end", () => settle())
      response.on("close", () => settle())
      response.on("error", () => settle())
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        frames,
        wire: () => raw,
        ended,
        release: () => request.destroy(),
      })
    })
    request.on("error", reject)
    request.end()
  })
}

let audit: AuditLog
let server: BackendServer | undefined
const peers: ReturnType<typeof scriptedPeer>[] = []

function peer(script: PeerScript): ReturnType<typeof scriptedPeer> {
  const started = scriptedPeer(script)
  peers.push(started)
  return started
}

beforeEach(() => {
  audit = createAuditLog()
})

afterEach(async () => {
  for (const started of peers.splice(0)) started.stop()
  const running = server
  server = undefined
  await running?.close()
})

async function start(script: PeerScript): Promise<{ session: AgentSession; pid: number }> {
  const started = peer(script)
  const opened = await startAgentSession({
    audit,
    transport: started.transport,
    agentId: AGENT,
    adapter: ADAPTER,
    grants: [CAPABILITY],
    budget: { maxCostUsd: 10, maxTokens: 1_000_000 },
    lifecycleTimeoutMs: 10_000,
    cancelTimeoutMs: 2_000,
    terminateGraceMs: 1_000,
  })
  if (!opened.ok) throw new Error(`the session did not start: ${opened.refusal.message}`)
  return { session: opened.session, pid: started.pid }
}

async function launch(session?: AgentSession): Promise<BackendServer> {
  const started = await startServer({
    token: TOKEN,
    allowedOrigins: [ORIGIN],
    ...(session === undefined ? {} : { session }),
  })
  server = started
  return started
}

const AUTHENTICATED = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }

describe("the session stream sits behind the launch bearer and the Origin allowlist", () => {
  it("answers 401 without the bearer, and sends no event at all", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const client = await open(port, SESSION_EVENTS_PATH, { origin: ORIGIN })
    await client.ended

    expect(client.status).toBe(401)
    expect(client.frames).toHaveLength(0)
    expect(client.headers["content-type"]).toBe("text/plain; charset=utf-8")
  })

  it("answers 401 with a foreign Origin, even when the bearer is right", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const client = await open(port, SESSION_EVENTS_PATH, {
      authorization: `Bearer ${TOKEN}`,
      origin: OTHER_ORIGIN,
    })
    await client.ended

    expect(client.status).toBe(401)
    expect(client.headers["access-control-allow-origin"]).toBeUndefined()
    expect(client.frames).toHaveLength(0)
    expect(session.events()).toHaveLength(0)
    expect(audit.records()).toHaveLength(1)
  })
})

describe("a scripted session's events are served in order and the stream ends with it", () => {
  it("delivers every recorded event, in order, with sequence ids, then one end frame", async () => {
    const { session, pid } = await start("complete")
    const { port } = await launch(session)

    // Connected before the turn: the stream has to follow the session, not read it afterwards.
    const client = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    expect(client.status).toBe(200)
    expect(client.headers["content-type"]).toBe("text/event-stream; charset=utf-8")
    expect(client.headers["cache-control"]).toBe("no-store")

    const turn = await session.prompt("Write the launch copy")
    expect(turn.ok).toBe(true)
    const end = await session.close()

    await client.ended
    const recorded = session.events()
    expect(recorded.length).toBeGreaterThan(1)

    const events = client.frames.filter((frame) => frame.event === "session.event")
    const endings = client.frames.filter((frame) => frame.event === "session.end")

    // The wire carries exactly the session's own stream: same events, same order.
    expect(events.map((frame) => JSON.parse(frame.data) as AcpNotification)).toEqual([...recorded])
    expect(events.map((frame) => frame.id)).toEqual(
      recorded.map((_event, index) => String(index + 1)),
    )

    // One end frame, last on the wire, naming how the session ended.
    expect(endings).toHaveLength(1)
    expect(client.frames.at(-1)?.event).toBe("session.end")
    expect(JSON.parse(endings[0]?.data ?? "{}")).toEqual({
      sessionId: session.id,
      outcome: end.outcome,
      reason: end.reason,
      detail: end.detail,
    })
    expect(JSON.parse(endings[0]?.data ?? "{}").outcome).toBe("completed")

    // Nothing is left running behind it: the peer the session drove is really gone.
    expect(await waitUntilGone(pid, 5_000)).toBe(true)
  })

  it("ends on a kill switch too, and the stream stops growing there", async () => {
    const { session, pid } = await start("runaway")
    const { port } = await launch(session)

    const client = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    const turn = session.prompt("Go on forever")
    await waitFor("the peer streaming", () => session.events().length >= 4)

    await session.kill()
    await client.ended

    const endFrame = client.frames.find((frame) => frame.event === "session.end")
    expect(JSON.parse(endFrame?.data ?? "{}")).toMatchObject({
      sessionId: session.id,
      outcome: "killed",
      reason: "kill_switch",
    })
    expect(client.frames.at(-1)?.event).toBe("session.end")
    expect(await waitUntilGone(pid, 5_000)).toBe(true)
    expect(await turn).toMatchObject({ ok: false })
  })

  it("answers 405 to a write, so the route is one method and cannot append", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const client = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED, "POST")
    await client.ended

    expect(client.status).toBe(405)
    expect(client.headers.allow).toBe("GET, OPTIONS")
    expect(client.frames).toHaveLength(0)
  })
})

describe("every follower reads the whole stream, and one leaving does not disturb another", () => {
  it("gives two followers opened before the turn the whole recording, byte for byte", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    // Both connected before the turn, so both follow it rather than reading it afterwards.
    const first = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    const second = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)

    const turn = await session.prompt("Write the launch copy")
    expect(turn.ok).toBe(true)
    await session.close()
    await Promise.all([first.ended, second.ended])

    const recorded = session.events()
    expect(recorded.length).toBeGreaterThan(1)

    const events = first.frames.filter((frame) => frame.event === "session.event")
    // Ids 1..n, in the session's own order, with exactly one end frame trailing them.
    expect(events.map((frame) => JSON.parse(frame.data) as AcpNotification)).toEqual([...recorded])
    expect(events.map((frame) => frame.id)).toEqual(recorded.map((_, at) => String(at + 1)))
    expect(first.frames.filter((frame) => frame.event === "session.end")).toHaveLength(1)
    expect(first.frames.at(-1)?.event).toBe("session.end")

    // The second follower got the same recording, not a shortened or reordered copy of it.
    expect(first.wire().length).toBeGreaterThan(0)
    expect(second.wire()).toBe(first.wire())
  })

  it("stops a released follower's frames mid-stream while the other still completes", async () => {
    const { session, pid } = await start("runaway")
    const { port } = await launch(session)

    const leaving = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    const staying = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    const turn = session.prompt("Go on forever")
    await waitFor(
      "both followers reading",
      () => leaving.frames.length >= 2 && staying.frames.length >= 2,
    )

    // One reader walks away mid-stream. From here on its response is closed to the server.
    leaving.release()
    await leaving.ended
    const stoppedAt = leaving.frames.length
    expect(stoppedAt).toBeGreaterThan(0)
    expect(leaving.frames.some((frame) => frame.event === "session.end")).toBe(false)

    // The peer keeps streaming, so the one still following has more to read than the other saw.
    await waitFor("the remaining follower to read on", () => staying.frames.length > stoppedAt + 1)
    await session.kill()
    await staying.ended

    // The released stream never wrote again, not even the end frame.
    expect(leaving.frames).toHaveLength(stoppedAt)
    expect(leaving.frames.some((frame) => frame.event === "session.end")).toBe(false)

    // The follower that stayed read exactly that prefix, then the rest, then the end.
    const stayed = staying.frames.filter((frame) => frame.event === "session.event")
    expect(stayed.slice(0, stoppedAt).map((frame) => frame.data)).toEqual(
      leaving.frames.map((frame) => frame.data),
    )
    expect(stayed.map((frame) => JSON.parse(frame.data) as AcpNotification)).toEqual([
      ...session.events(),
    ])
    expect(staying.frames.at(-1)?.event).toBe("session.end")
    expect(JSON.parse(staying.frames.at(-1)?.data ?? "{}")).toMatchObject({
      sessionId: session.id,
      outcome: "killed",
      reason: "kill_switch",
    })
    expect(await waitUntilGone(pid, 5_000)).toBe(true)
    expect(await turn).toMatchObject({ ok: false })
  })
})

describe("a launch with no session serves no stream", () => {
  it("answers 404, as it did before this route existed", async () => {
    const { port } = await launch()

    const client = await open(port, SESSION_EVENTS_PATH, AUTHENTICATED)
    await client.ended

    expect(client.status).toBe(404)
    expect(client.headers["content-type"]).toBe("text/plain; charset=utf-8")
    expect(client.frames).toHaveLength(0)
  })
})
