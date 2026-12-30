import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { createSessionPrompter } from "../src/session-prompt.ts"

const TOKEN = "launch-token-for-tests-5b1e8d02"
const ORIGIN = "http://127.0.0.1:5173"

interface Seen {
  readonly method: string | undefined
  readonly path: string | undefined
  readonly authorization: string | undefined
  readonly origin: string | undefined
  readonly body: unknown
}

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    ),
  )
})

async function launch(status = 200, answer: unknown = { ok: true }) {
  const seen: Seen[] = []
  const server = createServer((request, response) => {
    let body = ""
    request.setEncoding("utf8")
    request.on("data", (chunk: string) => {
      body += chunk
    })
    request.on("end", () => {
      seen.push({
        method: request.method,
        path: request.url,
        authorization: request.headers.authorization,
        origin: request.headers.origin,
        body: JSON.parse(body),
      })
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify(answer))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  const prompter = createSessionPrompter({
    baseUrl: () => `http://127.0.0.1:${String(port)}`,
    token: () => TOKEN,
    origin: () => ORIGIN,
  })
  return { seen, prompter }
}

const SELECTION = {
  provider: "claude",
  model: "claude-sonnet-4",
  options: [
    { id: "effort", value: "high" },
    { id: "thinking", value: true },
  ],
}

describe("the extended prompt body", () => {
  it("forwards selection, modes and dispatch next to the text and answers the run", async () => {
    const { seen, prompter } = await launch(200, {
      ok: true,
      runId: "run-1",
      status: "queued",
      stopReason: "queued",
      usage: { tokens: 0, costUsd: 0 },
    })
    const options = {
      selection: SELECTION,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      dispatch: "queue",
      clientId: "client-1",
    }

    const outcome = await prompter.prompt("hi", undefined, options)

    expect(outcome).toMatchObject({ ok: true, runId: "run-1", status: "queued" })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      method: "POST",
      path: "/session/prompt",
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
    })
    expect(seen[0]?.body).toEqual({ text: "hi", ...options })
  })

  it.each([
    ["a non-object", "nope"],
    ["an unknown key", { route: "/x" }],
    ["a provider outside the set", { selection: { ...SELECTION, provider: "gpt" } }],
    ["a non-string model", { selection: { ...SELECTION, model: 3 } }],
    [
      "an option with an object value",
      { selection: { ...SELECTION, options: [{ id: "a", value: {} }] } },
    ],
    ["a bad runtime mode", { runtimeMode: "root" }],
    ["a bad interaction mode", { interactionMode: "chaos" }],
    ["a bad dispatch", { dispatch: "now" }],
    ["a bad client id", { clientId: "../x" }],
    ["the client itself instead of its id", { clientId: { name: "x", brandNotes: "y" } }],
  ])("refuses %s as malformed_request and never posts", async (_label, options) => {
    const { seen, prompter } = await launch()

    const outcome = await prompter.prompt("hi", undefined, options)

    expect(outcome).toMatchObject({ ok: false, refusal: { code: "malformed_request" } })
    expect(seen).toEqual([])
  })
})

describe("interrupt and force-stop", () => {
  it("post to their fixed routes with the bearer and Origin and answer the run", async () => {
    const { seen, prompter } = await launch(200, { ok: true, runId: "run-1" })

    await expect(prompter.interrupt()).resolves.toEqual({ ok: true, runId: "run-1" })
    await expect(prompter.forceStop()).resolves.toEqual({ ok: true, runId: "run-1" })

    expect(seen.map((s) => [s.method, s.path, s.authorization, s.origin, s.body])).toEqual([
      ["POST", "/session/interrupt", `Bearer ${TOKEN}`, ORIGIN, {}],
      ["POST", "/session/force-stop", `Bearer ${TOKEN}`, ORIGIN, {}],
    ])
  })

  it("hands back the backend's typed refusal unchanged", async () => {
    const refusal = { code: "nothing_to_stop", message: "no run is active" }
    const { prompter } = await launch(409, { ok: false, refusal })

    await expect(prompter.interrupt()).resolves.toEqual({ ok: false, refusal })
  })
})

describe("archive and delete", () => {
  it("post the conversation to their own routes", async () => {
    const { seen, prompter } = await launch()
    await expect(prompter.archive("new-1", true)).resolves.toEqual({ ok: true })
    await expect(prompter.remove("new-1")).resolves.toEqual({ ok: true })
    expect(seen.map(({ path, body }) => [path, body])).toEqual([
      ["/session/archive", { threadId: "new-1", archived: true }],
      ["/session/delete", { threadId: "new-1" }],
    ])
  })

  it("never post without a valid conversation", async () => {
    const { seen, prompter } = await launch()
    for (const threadId of [undefined, "../x", 3]) {
      const refused = { ok: false, refusal: { code: "malformed_request" } }
      await expect(prompter.remove(threadId)).resolves.toMatchObject(refused)
      await expect(prompter.archive(threadId, true)).resolves.toMatchObject(refused)
    }
    expect(seen).toEqual([])
  })
})

const GUIDE = { kind: "skill", id: "aivora.skill.video", label: "/Guía" }

describe("the references of a prompt", () => {
  it("travel with it, and a malformed one stops it", async () => {
    const { seen, prompter } = await launch()
    await prompter.prompt("/Guía", undefined, { references: [GUIDE] })
    expect(seen[0]?.body).toMatchObject({ text: "/Guía", references: [GUIDE] })
    const bad = { references: [{ ...GUIDE, path: 3, kind: "folder" }] }
    await expect(prompter.prompt("/Guía", undefined, bad)).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    expect(seen).toHaveLength(1)
  })
})

describe("queue commands", () => {
  it.each([
    [{ action: "promote", runId: "r1" }, "/session/queue/promote", { runId: "r1" }],
    [
      { action: "edit", runId: "r1", text: "new" },
      "/session/queue/edit",
      { runId: "r1", text: "new" },
    ],
    [
      { action: "edit", runId: "r1", text: "/Guía", references: [GUIDE] },
      "/session/queue/edit",
      { runId: "r1", text: "/Guía", references: [GUIDE] },
    ],
    [{ action: "cancel", runId: "r1" }, "/session/queue/cancel", { runId: "r1" }],
    [{ action: "resume" }, "/session/queue/resume", {}],
  ])("posts %j to its own route", async (command, path, body) => {
    const { seen, prompter } = await launch()

    await expect(prompter.queue(command)).resolves.toEqual({ ok: true })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: "POST", path, body, origin: ORIGIN })
  })

  it.each([
    ["no command", undefined],
    ["an unknown action", { action: "drop", runId: "r1" }],
    ["promote without a runId", { action: "promote" }],
    ["cancel with a blank runId", { action: "cancel", runId: " " }],
    ["edit without text", { action: "edit", runId: "r1" }],
    ["edit with a non-string text", { action: "edit", runId: "r1", text: 4 }],
    ["edit with a bad reference", { action: "edit", runId: "r1", text: "x", references: [{}] }],
    ["an unknown key", { action: "resume", route: "/x" }],
  ])("refuses %s as malformed_request and never posts", async (_label, command) => {
    const { seen, prompter } = await launch()

    await expect(prompter.queue(command)).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    expect(seen).toEqual([])
  })
})

describe("respond", () => {
  it.each([
    [{ requestId: "q1", decision: "accept" }],
    [{ requestId: "q1", decision: "decline", feedback: "no" }],
    [{ requestId: "q1", answers: { a: "x", b: ["y", "z"] } }],
  ])("posts %j to the respond route", async (answer) => {
    const { seen, prompter } = await launch()

    await expect(prompter.respond(answer)).resolves.toEqual({ ok: true })

    expect(seen[0]).toMatchObject({ path: "/session/requests/respond", body: answer })
  })

  it.each([
    ["no answer", undefined],
    ["no requestId", { decision: "accept" }],
    ["a blank requestId", { requestId: "", decision: "accept" }],
    ["neither decision nor answers", { requestId: "q1" }],
    ["both decision and answers", { requestId: "q1", decision: "accept", answers: {} }],
    ["an unknown decision", { requestId: "q1", decision: "maybe" }],
    ["a non-string feedback", { requestId: "q1", decision: "accept", feedback: 1 }],
    ["feedback with answers", { requestId: "q1", answers: {}, feedback: "x" }],
    ["answers with a number", { requestId: "q1", answers: { a: 1 } }],
    ["answers with a mixed array", { requestId: "q1", answers: { a: ["x", 2] } }],
    ["answers as an array", { requestId: "q1", answers: ["x"] }],
    ["an unknown key", { requestId: "q1", decision: "accept", route: "/x" }],
  ])("refuses %s as malformed_request and never posts", async (_label, answer) => {
    const { seen, prompter } = await launch()

    await expect(prompter.respond(answer)).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    expect(seen).toEqual([])
  })
})

describe("commands that cannot be sent", () => {
  it("refuse with no_session_running when no backend has started", async () => {
    const prompter = createSessionPrompter({
      baseUrl: () => undefined,
      token: () => TOKEN,
      origin: () => ORIGIN,
    })

    await expect(prompter.interrupt()).resolves.toMatchObject({
      ok: false,
      refusal: { code: "no_session_running" },
    })
    await expect(prompter.queue({ action: "resume" })).resolves.toMatchObject({
      ok: false,
      refusal: { code: "no_session_running" },
    })
  })
})
