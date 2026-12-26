import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { PUBLICATIONS_CHANGE_CHANNEL, PUBLICATIONS_LIST_CHANNEL } from "../src/channels.ts"
import { createPublicationsClient } from "../src/publications.ts"

const COMMAND = { kind: "start", pieceId: "p", revision: 3, mode: "now" } as const

describe("the publications bridge", () => {
  it("uses two fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
      return { ok: true, publications: [] }
    })
    await bridge.listPublications()
    await bridge.changePublication(COMMAND)
    expect(calls).toEqual([[PUBLICATIONS_LIST_CHANNEL], [PUBLICATIONS_CHANGE_CHANNEL, COMMAND]])
  })
})

describe("main's publications client", () => {
  function clientWith(answer: () => Response) {
    const requests: { url: string; init: RequestInit | undefined }[] = []
    const client = createPublicationsClient({
      baseUrl: () => "http://127.0.0.1:1",
      token: () => "launch-token",
      origin: () => "http://localhost:5173",
      fetch: (async (url: URL | string, init?: RequestInit) => {
        requests.push({ url: String(url), init })
        return answer()
      }) as typeof fetch,
    })
    return { client, requests }
  }

  it("carries this launch's bearer and refuses a malformed order without a request", async () => {
    const { client, requests } = clientWith(() => Response.json({ publications: [] }))
    await expect(client.change(COMMAND)).resolves.toEqual({ ok: true, publications: [] })
    await expect(client.change({ kind: "retry" })).resolves.toMatchObject({
      refusal: { code: "malformed_request" },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe("http://127.0.0.1:1/publications")
    expect(requests[0]?.init?.headers).toMatchObject({ authorization: "Bearer launch-token" })
  })

  it("keeps the backend's refusal and hides an answer it cannot read", async () => {
    const refusal = { code: "already_running", message: "Ya hay una." }
    const busy = clientWith(() =>
      Response.json({ error: refusal.code, message: refusal.message }, { status: 409 }),
    )
    await expect(busy.client.change(COMMAND)).resolves.toEqual({ ok: false, refusal })
    await expect(
      clientWith(() => Response.json({ publications: [{}] })).client.list(),
    ).resolves.toMatchObject({ refusal: { code: "publications_failed" } })
  })
})
