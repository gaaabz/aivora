import type { ProviderRun } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { type BackendServer, startServer } from "../src/server.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { StateStore } from "../src/session/state-store.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"
import { waitFor } from "./lib/scripted-peer.ts"
import { openSessionClient, type SessionClient } from "./lib/session-client.ts"

const TOKEN = "launch-token-for-tests-9e2b4d11"
const ORIGIN = "http://127.0.0.1:5173"
const WINDOW = 4

let adapter: FakeAdapter
let orchestrator: SessionOrchestrator
let server: BackendServer
const clients: SessionClient[] = []

async function boot(window?: number): Promise<void> {
  const broker = new RequestBroker()
  adapter = new FakeAdapter(broker)
  orchestrator = new SessionOrchestrator({
    adapters: { claude: adapter },
    broker,
    store: new StateStore({ selection: SELECTION }),
    cwd: process.cwd(),
    ...(window === undefined ? {} : { eventWindow: window }),
  })
  server = await startServer({ token: TOKEN, allowedOrigins: [ORIGIN], orchestrator })
}

async function shutdown(): Promise<void> {
  for (const client of clients.splice(0)) client.release()
  await orchestrator.close()
  await server.close()
}

beforeEach(() => boot())

afterEach(() => shutdown())

const headers = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }

async function post(path: string, body: unknown, extra: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", ...extra },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return { status: response.status, json: (await response.json()) as Record<string, unknown> }
}

async function follow(lastEventId?: string): Promise<SessionClient> {
  const client = await openSessionClient(server.port, "/session/events", {
    ...headers,
    ...(lastEventId === undefined ? {} : { "last-event-id": lastEventId }),
  })
  clients.push(client)
  return client
}

describe("S7: the event stream", () => {
  it("replays only events after Last-Event-ID", async () => {
    const answer = await post("/session/prompt", { text: "one" })
    expect(answer).toMatchObject({
      status: 200,
      json: {
        ok: true,
        status: "starting",
        stopReason: "accepted",
        usage: { tokens: 0, costUsd: 0 },
      },
    })
    await waitFor("events", () => orchestrator.snapshot().seq >= 5)
    const all = await follow()
    await waitFor("every event", () => all.frames.length === orchestrator.snapshot().seq)
    expect(all.frames.every((frame) => frame.event === "provider.event")).toBe(true)
    expect(all.frames.map((frame) => frame.id)).toEqual(
      all.frames.map((_, index) => String(index + 1)),
    )

    const seq = orchestrator.snapshot().seq
    const tail = await follow(String(seq - 2))
    await waitFor("the tail", () => tail.frames.length === 2)
    expect(tail.frames.map((frame) => frame.id)).toEqual([String(seq - 1), String(seq)])

    adapter.finish()
    await waitFor("the live event", () => tail.frames.length === 3)
    expect(JSON.parse(tail.frames[2]?.data ?? "{}")).toMatchObject({
      type: "run.updated",
      run: { status: "completed" },
    })
  })

  it("sends one snapshot when the cursor is older than the window", async () => {
    await shutdown()
    await boot(WINDOW)
    await post("/session/prompt", { text: "one" })
    adapter.finish()
    await waitFor("more events than the window", () => orchestrator.snapshot().seq > WINDOW)
    const stale = await follow("0")
    await waitFor("the snapshot", () => stale.frames.length >= 1)
    const frame = stale.frames[0]
    expect(frame?.event).toBe("provider.snapshot")
    const snapshot = JSON.parse(frame?.data ?? "{}") as {
      seq: number
      runs: ProviderRun[]
      items: { text?: string }[]
    }
    expect(frame?.id).toBe(String(snapshot.seq))
    expect(snapshot.runs.map((run) => run.status)).toEqual(["completed"])
    expect(snapshot.items.some((item) => item.text === "hello")).toBe(true)
    expect(stale.frames).toHaveLength(1)

    const future = await follow("999")
    await waitFor("the snapshot for a future cursor", () => future.frames.length === 1)
    expect(future.frames[0]?.event).toBe("provider.snapshot")
  })

  it("keeps the stream open and refuses without credentials", async () => {
    const open = await follow()
    expect(open.status).toBe(200)
    expect(open.headers["content-type"]).toContain("text/event-stream")
    const refused = await openSessionClient(server.port, "/session/events", {})
    clients.push(refused)
    expect(refused.status).toBe(401)
    const post405 = await fetch(`http://127.0.0.1:${server.port}/session/events`, {
      method: "POST",
      headers,
    })
    expect(post405.status).toBe(405)
  })
})

describe("R9: the routes answer typed 4xx for invalid state", () => {
  it("answers nothing_to_stop with 409", async () => {
    for (const path of ["/session/interrupt", "/session/force-stop"]) {
      expect(await post(path, {})).toEqual({
        status: 409,
        json: { ok: false, refusal: { code: "nothing_to_stop", message: expect.any(String) } },
      })
    }
  })

  it("runs the queue routes", async () => {
    const first = await post("/session/prompt", { text: "one" })
    const second = await post("/session/prompt", { text: "two", dispatch: "queue" })
    expect(second).toMatchObject({ status: 200, json: { status: "queued", stopReason: "queued" } })
    const id = second.json.runId
    expect(await post("/session/queue/edit", { runId: id, text: "two!" })).toEqual({
      status: 200,
      json: { ok: true },
    })
    expect(await post("/session/queue/promote", { runId: id })).toMatchObject({
      status: 409,
      json: { refusal: { code: "steer_unsupported" } },
    })
    expect(await post("/session/queue/cancel", { runId: id })).toEqual({
      status: 200,
      json: { ok: true },
    })
    expect(await post("/session/queue/cancel", { runId: id })).toMatchObject({
      status: 409,
      json: { refusal: { code: "run_not_queued" } },
    })
    expect(await post("/session/queue/cancel", { runId: first.json.runId })).toMatchObject({
      status: 409,
      json: { refusal: { code: "run_not_queued" } },
    })
    expect(await post("/session/queue/cancel", { runId: "unknown" })).toMatchObject({
      status: 404,
      json: { refusal: { code: "run_not_found" } },
    })
    expect(await post("/session/queue/resume", {})).toEqual({ status: 200, json: { ok: true } })
  })

  it("answers request errors with 409 and malformed bodies with 400", async () => {
    await post("/session/prompt", { text: "one" })
    await waitFor("the run", () => orchestrator.snapshot().runs.length === 1)
    adapter.openApproval("req-1")
    expect(
      await post("/session/requests/respond", { requestId: "req-1", answers: {} }),
    ).toMatchObject({
      status: 409,
      json: { refusal: { code: "invalid_response" } },
    })
    expect(
      await post("/session/requests/respond", { requestId: "req-1", decision: "accept" }),
    ).toEqual({ status: 200, json: { ok: true } })
    expect(
      await post("/session/requests/respond", { requestId: "req-1", decision: "accept" }),
    ).toMatchObject({ status: 409, json: { refusal: { code: "already_resolved" } } })
    expect(
      await post("/session/requests/respond", { requestId: "gone", decision: "accept" }),
    ).toMatchObject({ status: 409, json: { refusal: { code: "request_not_live" } } })

    for (const [path, body] of [
      ["/session/prompt", "not json"],
      ["/session/prompt", { text: "  " }],
      ["/session/prompt", { text: "x", dispatch: "later" }],
      ["/session/prompt", { text: "x", selection: { provider: "nope", model: "m", options: [] } }],
      ["/session/prompt", { text: "x", runtimeMode: "yolo" }],
      ["/session/queue/edit", { runId: "a" }],
      ["/session/queue/promote", {}],
      ["/session/requests/respond", { requestId: "req-1" }],
      ["/session/requests/respond", { decision: "accept" }],
    ] as const) {
      expect(await post(path, body)).toMatchObject({
        status: 400,
        json: { ok: false, refusal: { code: "malformed_request" } },
      })
    }
  })

  it("answers a question, and dismisses one without answering it", async () => {
    await post("/session/prompt", { text: "one" })
    await waitFor("the run", () => adapter.calls.length === 1)
    const answered = adapter.openQuestion("q-1")
    await waitFor("the question", () => orchestrator.snapshot().runs[0]?.status === "waiting")
    expect(
      await post("/session/requests/respond", { requestId: "q-1", answers: { q: "Reels" } }),
    ).toEqual({ status: 200, json: { ok: true } })
    expect(await answered).toEqual({ kind: "resolved", response: { answers: { q: "Reels" } } })

    await waitFor("the run again", () => orchestrator.snapshot().runs[0]?.status === "running")
    const dismissed = adapter.openQuestion("q-2")
    await waitFor("the question", () => orchestrator.snapshot().runs[0]?.status === "waiting")
    expect(
      await post("/session/requests/respond", { requestId: "q-2", decision: "cancel" }),
    ).toEqual({ status: 200, json: { ok: true } })
    expect(await dismissed).toEqual({ kind: "cancelled" })
  })

  it("keeps the bearer, Origin, method and size checks", async () => {
    const url = `http://127.0.0.1:${server.port}/session/interrupt`
    expect((await fetch(url, { method: "POST" })).status).toBe(401)
    expect(
      (await fetch(url, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } })).status,
    ).toBe(401)
    expect((await fetch(url, { headers })).status).toBe(405)
    const preflight = await fetch(url, { method: "OPTIONS", headers: { origin: ORIGIN } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS")
    const big = await post("/session/queue/cancel", { runId: "x".repeat(70 * 1024) })
    expect(big.status).toBe(413)
  })

  it("answers no_session_running when the provider has no adapter", async () => {
    const answer = await post("/session/prompt", {
      text: "x",
      selection: { provider: "codex", model: "gpt", options: [] },
    })
    expect(answer).toMatchObject({ status: 409, json: { refusal: { code: "no_session_running" } } })
  })
})
