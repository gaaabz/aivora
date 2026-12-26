import { request as httpRequest } from "node:http"
import type { AcpNotification } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { type AgentSession, startAgentSession } from "../src/agent-session.ts"
import { type AuditLog, createAuditLog } from "../src/audit-log.ts"
import { type BackendServer, startServer } from "../src/server.ts"
import { answerSessionPrompt, SESSION_PROMPT_PATH } from "../src/session-prompt.ts"
import { SESSION_EVENTS_PATH } from "../src/session-stream.ts"
import { waitUntilGone } from "./lib/liveness.ts"
import { type PeerScript, scriptedPeer, waitFor } from "./lib/scripted-peer.ts"
import { openSessionClient } from "./lib/session-client.ts"

/**
 * The prompt route: one `POST /session/prompt` carrying a text, answered by the session's own turn.
 *
 * Until this route existed the chat had no way to send anything: the window could follow a session
 * but never start a turn, so the harness could not be exercised by a person at all. Every case here
 * drives the real loopback server with a real bearer and a real scripted peer, and asserts on
 * nothing but the bytes on the wire and the session's public surface.
 *
 * The properties asserted from outside:
 *  - the route sits behind the same bearer and Origin allowlist as every other route,
 *  - the text arrives at the agent verbatim (the `echo` script answers with what it received),
 *  - the answer is the turn's own outcome — accepted, or refused with the session's own code,
 *  - no session is a legible refusal with its own code, never a 500,
 *  - a peer that is already dead answers a refusal promptly instead of hanging.
 */

const TOKEN = "launch-token-for-tests-5a71fe20"
const ORIGIN = "http://127.0.0.1:5173"
const OTHER_ORIGIN = "http://evil.example"
const AGENT = "aivora.director.agency"
const ADAPTER = "acp-scripted"
const CAPABILITY = "aivora.tool.artifact.write"
const AUTHENTICATED = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }

interface Answer {
  readonly status: number
  readonly headers: Record<string, string | string[] | undefined>
  readonly body: string
}

function post(
  port: number,
  body: string,
  headers: Record<string, string> = AUTHENTICATED,
  method = "POST",
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: SESSION_PROMPT_PATH,
        method,
        headers: { "content-type": "application/json", ...headers },
      },
      (response) => {
        let text = ""
        response.setEncoding("utf8")
        response.on("data", (chunk: string) => {
          text += chunk
        })
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
        )
      },
    )
    request.on("error", reject)
    request.end(body)
  })
}

/** An answer's JSON, or a loud failure: an unparsable body is the defect, not a mismatch. */
function jsonOf(answer: Answer): Record<string, unknown> {
  const parsed: unknown = JSON.parse(answer.body)
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`the answer was not a JSON object: ${answer.body}`)
  }
  return parsed as Record<string, unknown>
}

function refusalOf(answer: Answer): { readonly code: string; readonly message: string } {
  const refusal = jsonOf(answer).refusal
  if (typeof refusal !== "object" || refusal === null) {
    throw new Error(`the answer carried no refusal: ${answer.body}`)
  }
  const { code, message } = refusal as Record<string, unknown>
  if (typeof code !== "string" || typeof message !== "string") {
    throw new Error(`the refusal was not legible: ${answer.body}`)
  }
  return { code, message }
}

/** Bounds a wait so a hang is a failing assertion instead of a stalled suite. */
async function within<T>(what: string, promise: Promise<T>, timeoutMs = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`never saw ${what} within ${timeoutMs}ms`)),
      timeoutMs,
    )
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

let audit: AuditLog
let server: BackendServer | undefined
const peers: ReturnType<typeof scriptedPeer>[] = []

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
  const started = scriptedPeer(script)
  peers.push(started)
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

describe("the prompt route sits behind the launch bearer and the Origin allowlist", () => {
  it("answers 401 without the bearer, and runs no turn", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const answer = await post(port, JSON.stringify({ text: "hello" }), { origin: ORIGIN })

    expect(answer.status).toBe(401)
    expect(answer.body).toBe("unauthorized")
    expect(session.events()).toHaveLength(0)
    expect(session.state).toBe("ready")
  })

  it("answers 401 with a foreign Origin, even when the bearer is right", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const answer = await post(port, JSON.stringify({ text: "hello" }), {
      authorization: `Bearer ${TOKEN}`,
      origin: OTHER_ORIGIN,
    })

    expect(answer.status).toBe(401)
    expect(answer.headers["access-control-allow-origin"]).toBeUndefined()
    expect(session.events()).toHaveLength(0)
  })

  it("answers a preflight for POST and 405 for any other method", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const preflight = await post(port, "", { origin: ORIGIN }, "OPTIONS")
    expect(preflight.status).toBe(204)
    expect(preflight.headers["access-control-allow-methods"]).toBe("POST, OPTIONS")

    const read = await post(port, "", AUTHENTICATED, "GET")
    expect(read.status).toBe(405)
    expect(read.headers.allow).toBe("POST, OPTIONS")
  })
})

describe("a prompt travels to the agent and comes back as the turn's outcome", () => {
  it("carries the text verbatim, streams its updates in order, and ends the session with a turn", async () => {
    const { session, pid } = await start("echo")
    const { port } = await launch(session)

    // Following before the turn: the stream has to serve what happens, not a summary later.
    const follower = await openSessionClient(port, SESSION_EVENTS_PATH, {
      ...AUTHENTICATED,
      accept: "text/event-stream",
    })
    expect(follower.status).toBe(200)

    const text = "write the launch copy, please"
    const answer = await post(port, JSON.stringify({ text }))

    expect(answer.status).toBe(200)
    expect(answer.headers["content-type"]).toBe("application/json; charset=utf-8")
    const body = jsonOf(answer)
    expect(body.ok).toBe(true)
    expect(body.stopReason).toBe("end_turn")
    expect(body.usage).toEqual({ tokens: 5, costUsd: 0 })

    // The agent's own words are in the stream: the text reached the agent, unaltered.
    const recorded = session.events()
    const chunks = recorded
      .filter((event) => event.method === "session/update")
      .map((event) => (event.params as { update?: { content?: { text?: string } } }).update)
      .map((update) => update?.content?.text)
      .filter((value): value is string => typeof value === "string")
    expect(chunks).toContain(text)

    // The turn ended; closing the session is the one end, and the stream carries it in order.
    const end = await session.close()
    expect(end.outcome).toBe("completed")
    expect(end.reason).toBe("turn_completed")

    await within("the session stream to end", follower.ended)
    const events = follower.frames.filter((frame) => frame.event === "session.event")
    expect(events.map((frame) => JSON.parse(frame.data) as AcpNotification)).toEqual([...recorded])
    const endings = follower.frames.filter((frame) => frame.event === "session.end")
    expect(endings).toHaveLength(1)
    expect(JSON.parse(endings[0]?.data ?? "{}")).toEqual({
      sessionId: session.id,
      outcome: end.outcome,
      reason: end.reason,
      detail: end.detail,
    })

    // Nothing is left running behind the turn.
    expect(await waitUntilGone(pid, 5_000)).toBe(true)
  })

  it("accepts two prompts in a row on one session", async () => {
    const { session } = await start("echo")
    const { port } = await launch(session)

    const first = await post(port, JSON.stringify({ text: "first" }))
    expect(first.status).toBe(200)
    expect(jsonOf(first).ok).toBe(true)
    const afterFirst = session.events().length

    const second = await post(port, JSON.stringify({ text: "second" }))
    expect(second.status).toBe(200)
    expect(jsonOf(second).ok).toBe(true)
    expect(session.events().length).toBeGreaterThan(afterFirst)

    const texts = session
      .events()
      .filter((event) => event.method === "session/update")
      .map((event) => (event.params as { update?: { content?: { text?: string } } }).update)
      .map((update) => update?.content?.text)
    expect(texts).toContain("first")
    expect(texts).toContain("second")
  })

  it("answers the session's own refusal when a turn is already running", async () => {
    const { session } = await start("cancel")
    const { port } = await launch(session)

    // `cancel` streams until it is cancelled, so this turn is still running when the next arrives.
    const running = post(port, JSON.stringify({ text: "long turn" }))
    await waitFor("the turn to start", () => session.state === "running")

    const refused = await within("the second prompt", post(port, JSON.stringify({ text: "again" })))
    expect(refused.status).toBe(409)
    expect(refusalOf(refused).code).toBe("turn_in_progress")

    await session.kill()
    const stopped = await within("the running turn", running)
    expect(stopped.status).toBe(409)
    expect(refusalOf(stopped).code).toBe("kill_switch")
  })
})

describe("a prompt with no session is a legible refusal, never a 500", () => {
  it("names no_session_running when the launch started no agent", async () => {
    const { port } = await launch()

    const answer = await post(port, JSON.stringify({ text: "anyone there?" }))

    expect(answer.status).toBe(409)
    expect(answer.status).not.toBe(500)
    expect(answer.headers["content-type"]).toBe("application/json; charset=utf-8")
    const refusal = refusalOf(answer)
    expect(refusal.code).toBe("no_session_running")
    expect(refusal.message.length).toBeGreaterThan(0)
  })

  it("refuses a body that is not JSON, and one whose text is blank", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)

    const notJson = await post(port, "not json")
    expect(notJson.status).toBe(400)
    expect(refusalOf(notJson).code).toBe("malformed_request")

    const missing = await post(port, JSON.stringify({}))
    expect(missing.status).toBe(400)
    expect(refusalOf(missing).code).toBe("malformed_request")

    const blank = await post(port, JSON.stringify({ text: "   " }))
    expect(blank.status).toBe(400)
    expect(refusalOf(blank).code).toBe("malformed_request")

    // Nothing reached the agent: a refused body runs no turn and grows no stream.
    expect(session.events()).toHaveLength(0)
    expect(session.state).toBe("ready")
  })
})

describe("a prompt while the peer is dead is refused, bounded", () => {
  it("answers the in-flight turn's failure when the peer dies mid-turn", async () => {
    const { session } = await start("die")
    const { port } = await launch(session)

    const answer = await within(
      "the prompt whose peer dies",
      post(port, JSON.stringify({ text: "?" })),
    )

    expect(answer.status).toBe(409)
    expect(refusalOf(answer).code).toBe("peer_closed")
    expect(session.end()?.outcome).toBe("failed")
  })

  it("refuses promptly when the peer is already gone", async () => {
    const { session } = await start("complete")
    const { port } = await launch(session)
    peers[0]?.stop()
    await within("the session to end with its peer", session.whenEnded())

    const answer = await within(
      "the prompt after the peer died",
      post(port, JSON.stringify({ text: "?" })),
    )

    expect(answer.status).toBe(409)
    expect(refusalOf(answer).code).toBe("session_ended")
    expect(answer.status).not.toBe(500)
  })
})

const B64 = (value: string | Buffer): string => Buffer.from(value).toString("base64")

function chunkTexts(session: AgentSession): string[] {
  return session
    .events()
    .filter((event) => event.method === "session/update")
    .map((event) => (event.params as { update?: { content?: { text?: string } } }).update)
    .map((update) => update?.content?.text)
    .filter((value): value is string => typeof value === "string")
}

function blocksReceived(session: AgentSession): unknown {
  const forwarded = chunkTexts(session)[1]
  return forwarded === undefined ? undefined : JSON.parse(forwarded)
}

describe("a prompt carries attachments to the agent as content blocks after the text", () => {
  it("maps an image, a text, a json and a pdf attachment to their blocks, in order", async () => {
    const { session } = await start("echo")
    const { port } = await launch(session)

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const pdf = Buffer.from("%PDF-1.4 binary")
    const answer = await post(
      port,
      JSON.stringify({
        text: "look at these",
        attachments: [
          { name: "shot.png", mimeType: "image/png", data: B64(png) },
          { name: "notes.md", mimeType: "text/markdown", data: B64("# héllo") },
          { name: "data.json", mimeType: "application/json", data: B64('{"a":1}') },
          { name: "spec.pdf", mimeType: "application/pdf", data: B64(pdf) },
        ],
      }),
    )

    expect(answer.status).toBe(200)
    expect(jsonOf(answer).ok).toBe(true)
    expect(chunkTexts(session)[0]).toBe("look at these")
    expect(blocksReceived(session)).toEqual([
      { type: "image", mimeType: "image/png", data: B64(png) },
      {
        type: "resource",
        resource: { uri: "attachment:///notes.md", mimeType: "text/markdown", text: "# héllo" },
      },
      {
        type: "resource",
        resource: {
          uri: "attachment:///data.json",
          mimeType: "application/json",
          text: '{"a":1}',
        },
      },
      {
        type: "resource",
        resource: { uri: "attachment:///spec.pdf", mimeType: "application/pdf", blob: B64(pdf) },
      },
    ])
  })

  it("delivers an attachment larger than 64 KiB, which the other routes would refuse", async () => {
    const { session } = await start("echo")
    const { port } = await launch(session)

    const data = B64(Buffer.alloc(300 * 1024, 7))
    const answer = await post(
      port,
      JSON.stringify({
        text: "big one",
        attachments: [{ name: "big.pdf", mimeType: "application/pdf", data }],
      }),
    )

    expect(answer.status).toBe(200)
    expect(jsonOf(answer).ok).toBe(true)
    expect(blocksReceived(session)).toEqual([
      {
        type: "resource",
        resource: { uri: "attachment:///big.pdf", mimeType: "application/pdf", blob: data },
      },
    ])
  })

  it("sends only the text block when attachments is absent or empty", async () => {
    const { session } = await start("echo")
    const { port } = await launch(session)

    expect((await post(port, JSON.stringify({ text: "plain" }))).status).toBe(200)
    expect((await post(port, JSON.stringify({ text: "empty", attachments: [] }))).status).toBe(200)

    expect(chunkTexts(session)).toEqual(["plain", "empty"])
  })
})

describe("an invalid attachment is a 400 malformed_request and never reaches the agent", () => {
  const png = { name: "shot.png", mimeType: "image/png", data: B64("x") }
  const cases: readonly [string, unknown][] = [
    ["attachments that is not an array", "nope"],
    ["an attachment that is not an object", ["nope"]],
    ["an unknown mimeType", [{ ...png, mimeType: "application/zip" }]],
    ["a missing mimeType", [{ name: "a", data: B64("x") }]],
    ["a missing name", [{ mimeType: "image/png", data: B64("x") }]],
    ["a blank name", [{ ...png, name: "  " }]],
    ["a data that is not a string", [{ ...png, data: 7 }]],
    ["a data that is not base64", [{ ...png, data: "not base64!" }]],
    ["a data with a data: prefix", [{ ...png, data: `data:image/png;base64,${B64("x")}` }]],
    ["more than 10 attachments", Array.from({ length: 11 }, () => png)],
  ]

  for (const [label, attachments] of cases) {
    it(`refuses ${label}`, async () => {
      const { session } = await start("echo")
      const { port } = await launch(session)

      const answer = await post(port, JSON.stringify({ text: "hi", attachments }))

      expect(answer.status).toBe(400)
      expect(answer.headers["content-type"]).toBe("application/json; charset=utf-8")
      const refused = refusalOf(answer)
      expect(refused.code).toBe("malformed_request")
      expect(refused.message.length).toBeGreaterThan(0)
      expect(session.events()).toHaveLength(0)
      expect(session.state).toBe("ready")
    })
  }

  it("accepts exactly 10 attachments", async () => {
    const { session } = await start("echo")
    const { port } = await launch(session)

    const answer = await post(
      port,
      JSON.stringify({ text: "hi", attachments: Array.from({ length: 10 }, () => png) }),
    )

    expect(answer.status).toBe(200)
    expect((blocksReceived(session) as unknown[]).length).toBe(10)
  })

  it("refuses an attachment whose decoded size is over 5 MiB, and accepts one of exactly 5 MiB", async () => {
    const calls: { text: string; attachments: unknown }[] = []
    const source = {
      prompt: (text: string, attachments?: unknown) => {
        calls.push({ text, attachments })
        return Promise.resolve({
          ok: true as const,
          stopReason: "end_turn" as const,
          usage: { tokens: 0, costUsd: 0 },
        })
      },
    }
    const limit = 5 * 1024 * 1024
    const body = (size: number): string =>
      JSON.stringify({
        text: "big",
        attachments: [
          { name: "big.pdf", mimeType: "application/pdf", data: B64(Buffer.alloc(size)) },
        ],
      })

    const over = await answerSessionPrompt(source, body(limit + 1))
    expect(over.status).toBe(400)
    expect(JSON.parse(over.body).refusal.code).toBe("malformed_request")
    expect(calls).toHaveLength(0)

    const exact = await answerSessionPrompt(source, body(limit))
    expect(exact.status).toBe(200)
    expect(calls).toHaveLength(1)
  })
})
