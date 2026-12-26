import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { LOTES_CHANGE_CHANNEL, LOTES_LIST_CHANNEL } from "../src/channels.ts"
import { createLotesClient } from "../src/lotes.ts"

const SNAPSHOT = {
  lotes: [{ id: "l", clientId: "c" }],
  pieces: [
    {
      id: "p",
      loteId: "l",
      clientId: "c",
      revision: 1,
      status: "draft",
      network: "facebook",
      format: "post",
      text: "Hola",
      hashtags: [],
      media: [],
    },
  ],
}
const COMMAND = { kind: "approve", pieceId: "p", revision: 1 } as const

describe("the lotes bridge", () => {
  it("uses two fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
      return { ok: true, ...SNAPSHOT }
    })
    await expect(bridge.listLotes()).resolves.toEqual({ ok: true, ...SNAPSHOT })
    await bridge.changeLote(COMMAND)
    expect(calls).toEqual([[LOTES_LIST_CHANNEL], [LOTES_CHANGE_CHANNEL, COMMAND]])
  })
})

describe("main's lotes client", () => {
  function clientWith(answer: () => Response) {
    const requests: { url: string; init: RequestInit | undefined }[] = []
    const client = createLotesClient({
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

  it("lists and changes with this launch's bearer and the renderer origin", async () => {
    const { client, requests } = clientWith(() => Response.json(SNAPSHOT))
    await expect(client.list()).resolves.toEqual({ ok: true, ...SNAPSHOT })
    await expect(client.change(COMMAND)).resolves.toEqual({ ok: true, ...SNAPSHOT })
    expect(requests.map(({ init }) => init?.method)).toEqual(["GET", "POST"])
    expect(requests[1]?.url).toBe("http://127.0.0.1:1/lotes")
    expect(requests[1]?.init?.body).toBe(JSON.stringify(COMMAND))
    expect(requests[1]?.init?.headers).toMatchObject({
      authorization: "Bearer launch-token",
      origin: "http://localhost:5173",
    })
  })

  it("refuses a malformed change without a request", async () => {
    const { client, requests } = clientWith(() => Response.json({}))
    await expect(client.change({ kind: "nope" })).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    await expect(client.change()).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
  })

  it("tells an old revision apart and hides an answer it cannot read", async () => {
    const stale = clientWith(() =>
      Response.json({ error: "stale_revision", message: "La pieza cambió." }, { status: 409 }),
    )
    await expect(stale.client.change(COMMAND)).resolves.toEqual({
      ok: false,
      refusal: { code: "stale_revision", message: "La pieza cambió." },
    })
    for (const answer of [
      () => new Response("unauthorized", { status: 401 }),
      () => Response.json({ ...SNAPSHOT, lotes: [] }),
      () => Response.json(null),
    ]) {
      await expect(clientWith(answer).client.list()).resolves.toMatchObject({
        ok: false,
        refusal: { code: "lotes_failed" },
      })
    }
  })
})
