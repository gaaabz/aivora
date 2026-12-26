import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { CLIENTS_LIST_CHANNEL, CLIENTS_SAVE_CHANNEL } from "../src/channels.ts"
import { createClientsClient } from "../src/clients.ts"

const DRAFT = { name: "Sol", initials: "S", color: "#22C55E", brandNotes: "" }
const CLIENT = { ...DRAFT, id: "a" }

describe("the clients bridge", () => {
  it("uses two fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
      return { ok: true, clients: [CLIENT] }
    })
    await expect(bridge.listClients()).resolves.toEqual({ ok: true, clients: [CLIENT] })
    await bridge.saveClient(DRAFT)
    expect(calls).toEqual([[CLIENTS_LIST_CHANNEL], [CLIENTS_SAVE_CHANNEL, DRAFT]])
  })
})

describe("main's clients client", () => {
  function clientWith(answer: () => Response, baseUrl: string | undefined = "http://127.0.0.1:1") {
    const requests: { url: string; init: RequestInit | undefined }[] = []
    const client = createClientsClient({
      baseUrl: () => baseUrl,
      token: () => "launch-token",
      origin: () => "http://localhost:5173",
      fetch: (async (url: URL | string, init?: RequestInit) => {
        requests.push({ url: String(url), init })
        return answer()
      }) as typeof fetch,
    })
    return { client, requests }
  }

  it("lists and saves with this launch's bearer and the renderer origin", async () => {
    const { client, requests } = clientWith(() => Response.json({ clients: [CLIENT] }))
    await expect(client.list()).resolves.toEqual({ ok: true, clients: [CLIENT] })
    await expect(client.save(DRAFT)).resolves.toEqual({ ok: true, clients: [CLIENT] })
    expect(requests.map(({ init }) => init?.method)).toEqual(["GET", "PUT"])
    expect(requests[1]?.url).toBe("http://127.0.0.1:1/clients")
    expect(requests[1]?.init?.body).toBe(JSON.stringify(DRAFT))
    expect(requests[1]?.init?.headers).toMatchObject({
      authorization: "Bearer launch-token",
      origin: "http://localhost:5173",
    })
  })

  it("refuses a malformed client without a request", async () => {
    const { client, requests } = clientWith(() => Response.json({}))
    await expect(client.save({ ...DRAFT, name: "" })).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    await expect(client.save()).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
  })

  it("hands over the backend's reason and hides an answer it cannot read", async () => {
    const refused = clientWith(() =>
      Response.json({ error: "unknown_client", message: "Ya no existe." }, { status: 404 }),
    )
    await expect(refused.client.save(CLIENT)).resolves.toEqual({
      ok: false,
      refusal: { code: "unknown_client", message: "Ya no existe." },
    })
    for (const answer of [
      () => new Response("unauthorized", { status: 401 }),
      () => Response.json({ clients: [DRAFT] }),
      () => Response.json(null),
    ]) {
      await expect(clientWith(answer).client.list()).resolves.toMatchObject({
        ok: false,
        refusal: { code: "clients_failed" },
      })
    }
  })
})
