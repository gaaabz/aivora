import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { createSessionPrompter, SESSION_PROMPT_PATH } from "../src/session-prompt.ts"

/**
 * Main's side of the prompt: the renderer asks, main sends, main answers.
 *
 * `session-prompt.ts` is held here against a real loopback server, so what is asserted is the
 * request that leaves this process — its one fixed path, this launch's bearer, the renderer's
 * Origin, and the text verbatim — and the outcome handed back through the bridge. The renderer
 * still owns no socket and names no route: it hands over one string.
 */

const TOKEN = "launch-token-for-tests-2d9f7e13"
const ORIGIN = "http://127.0.0.1:5173"

interface Seen {
  readonly method: string | undefined
  readonly path: string | undefined
  readonly headers: IncomingMessage["headers"]
  readonly body: string
}

interface Stub {
  readonly port: number
  readonly seen: Seen[]
  close(): Promise<void>
}

const stubs: Stub[] = []

afterEach(async () => {
  for (const stub of stubs.splice(0)) await stub.close()
})

/** A loopback server whose one behaviour the case supplies: answer, or never answer at all. */
async function stub(answer: (response: ServerResponse, body: string) => void): Promise<Stub> {
  const seen: Seen[] = []
  const server: Server = createServer((request, response) => {
    let body = ""
    request.setEncoding("utf8")
    request.on("data", (chunk: string) => {
      body += chunk
    })
    request.on("end", () => {
      seen.push({
        method: request.method,
        path: request.url,
        headers: request.headers,
        body,
      })
      answer(response, body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  const created: Stub = {
    port,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
  stubs.push(created)
  return created
}

function prompterFor(port: number, timeoutMs?: number) {
  return createSessionPrompter({
    baseUrl: () => `http://127.0.0.1:${String(port)}`,
    token: () => TOKEN,
    origin: () => ORIGIN,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

describe("the window's prompt reaches the backend's one route", () => {
  it("posts the text verbatim to /session/prompt with the launch bearer and the renderer Origin", async () => {
    const started = await stub((response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({ ok: true, stopReason: "end_turn", usage: { tokens: 5, costUsd: 0 } }),
      )
    })

    const outcome = await prompterFor(started.port).prompt("write the launch copy")

    expect(outcome).toEqual({
      ok: true,
      stopReason: "end_turn",
      usage: { tokens: 5, costUsd: 0 },
    })
    expect(started.seen).toHaveLength(1)
    expect(started.seen[0]?.method).toBe("POST")
    expect(started.seen[0]?.path).toBe(SESSION_PROMPT_PATH)
    expect(started.seen[0]?.path).toBe("/session/prompt")
    expect(started.seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(started.seen[0]?.headers.origin).toBe(ORIGIN)
    expect(started.seen[0]?.headers["content-type"]).toBe("application/json")
    expect(JSON.parse(started.seen[0]?.body ?? "{}")).toEqual({ text: "write the launch copy" })
  })

  it("hands back the session's own refusal unchanged", async () => {
    const started = await stub((response) => {
      response.writeHead(409, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          ok: false,
          refusal: { code: "session_ended", message: "session acp-peer-session has ended" },
        }),
      )
    })

    const outcome = await prompterFor(started.port).prompt("hello")

    expect(outcome).toEqual({
      ok: false,
      refusal: { code: "session_ended", message: "session acp-peer-session has ended" },
    })
  })
})

describe("a prompt that cannot happen is a legible refusal", () => {
  it("refuses a text that is not a non-blank string without sending anything", async () => {
    const started = await stub((response) => {
      response.writeHead(200)
      response.end()
    })
    const prompter = prompterFor(started.port)

    for (const text of [undefined, "", "   ", 42 as unknown as string]) {
      const outcome = await prompter.prompt(text)
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expect(outcome.refusal.code).toBe("malformed_request")
    }
    expect(started.seen).toHaveLength(0)
  })

  it("refuses when no backend has started", async () => {
    const outcome = await createSessionPrompter({
      baseUrl: () => undefined,
      token: () => TOKEN,
      origin: () => ORIGIN,
    }).prompt("hello")

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.refusal.code).toBe("no_session_running")
  })

  it("refuses when the backend cannot be reached", async () => {
    const started = await stub(() => undefined)
    const port = started.port
    await started.close()

    const outcome = await prompterFor(port).prompt("hello")

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.refusal.code).toBe("backend_unreachable")
  })

  it("refuses an answer it cannot read instead of inventing a turn", async () => {
    const started = await stub((response) => {
      response.writeHead(500, { "content-type": "text/plain" })
      response.end("internal error")
    })

    const outcome = await prompterFor(started.port).prompt("hello")

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.refusal.code).toBe("prompt_failed")
      expect(outcome.refusal.message).toContain("500")
    }
  })

  it("bounds the wait, so a wedged backend cannot hang the window", async () => {
    // This stub receives the prompt and never answers it.
    const started = await stub(() => undefined)

    const outcome = await prompterFor(started.port, 50).prompt("hello")

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.refusal.code).toBe("prompt_failed")
      expect(outcome.refusal.message).toContain("50")
    }
  })
})

describe("attachments travel in the JSON body", () => {
  const OK = JSON.stringify({
    ok: true,
    stopReason: "end_turn",
    usage: { tokens: 1, costUsd: 0 },
  })
  const attachments = [{ name: "shot.png", mimeType: "image/png", data: "aGVsbG8=" }]

  it("forwards valid attachments next to the text", async () => {
    const started = await stub((response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(OK)
    })

    const outcome = await prompterFor(started.port).prompt("look", attachments)

    expect(outcome.ok).toBe(true)
    expect(JSON.parse(started.seen[0]?.body ?? "{}")).toEqual({ text: "look", attachments })
  })

  it("omits the attachments key when there are none", async () => {
    const started = await stub((response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(OK)
    })
    const prompter = prompterFor(started.port)

    await prompter.prompt("a")
    await prompter.prompt("b", [])

    expect(started.seen.map((seen) => JSON.parse(seen.body))).toEqual([
      { text: "a" },
      { text: "b" },
    ])
  })

  it.each([
    [
      "a disallowed type",
      [{ name: "a.exe", mimeType: "application/x-msdownload", data: "aGVsbG8=" }],
    ],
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
    ["a non-array", "nope"],
  ])("refuses %s as malformed_request and never posts", async (_label, invalid) => {
    const started = await stub((response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(OK)
    })

    const outcome = await prompterFor(started.port).prompt("look", invalid)

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.refusal.code).toBe("malformed_request")
      expect(outcome.refusal.message).toContain("attachment")
    }
    expect(started.seen).toEqual([])
  })
})
