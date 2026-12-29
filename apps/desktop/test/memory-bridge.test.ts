import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import {
  MEMORY_CHANGE_CHANNEL,
  MEMORY_ENTRIES_CHANNEL,
  MEMORY_OBSIDIAN_CHANNEL,
  MEMORY_STATUS_CHANNEL,
} from "../src/channels.ts"
import { createMemoryClient } from "../src/memory.ts"

const STATUS = { state: "absent", checking: false, downloadBytes: 1 }

function clientWith(answer: () => Response) {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const client = createMemoryClient({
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

describe("the memory bridge", () => {
  it("uses fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => void calls.push(args))
    await bridge.memoryStatus()
    await bridge.changeMemory("install")
    await bridge.memoryEntries({ query: "tono" })
    await bridge.setObsidianFolder(null)
    expect(calls).toEqual([
      [MEMORY_STATUS_CHANNEL],
      [MEMORY_CHANGE_CHANNEL, "install"],
      [MEMORY_ENTRIES_CHANNEL, { query: "tono" }],
      [MEMORY_OBSIDIAN_CHANNEL, null],
    ])
  })

  it("asks the backend with this launch's bearer and the renderer origin", async () => {
    const { client, requests } = clientWith(() => Response.json(STATUS))
    await expect(client.status()).resolves.toEqual({ ok: true, status: STATUS })
    await expect(client.change("install")).resolves.toEqual({ ok: true, status: STATUS })
    expect(requests.map(({ init }) => init?.method)).toEqual(["GET", "POST"])
    expect(requests[1]).toMatchObject({
      url: "http://127.0.0.1:1/memory",
      init: {
        body: '{"action":"install"}',
        headers: { authorization: "Bearer launch-token", origin: "http://localhost:5173" },
      },
    })
  })

  it("sends only valid entry requests and shows the backend's reason for a refusal", async () => {
    const listed = { ok: true, entries: [], total: 0 }
    const { client, requests } = clientWith(() => Response.json(listed))
    await expect(client.entries({ clientId: "../otro" })).resolves.toMatchObject({ ok: false })
    await expect(client.setObsidianFolder(3)).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
    await expect(client.entries({ forget: "all", project: "otro" })).resolves.toEqual(listed)
    expect(requests[0]).toMatchObject({
      url: "http://127.0.0.1:1/memory/entries",
      init: { method: "POST", body: '{"forget":"all"}' },
    })
    const approve = { id: 1, revision: 2 }
    await expect(client.entries({ approve })).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(1)
    await client.entries({ clientId: "sol", approve })
    expect(requests[1]?.init?.body).toBe(JSON.stringify({ clientId: "sol", approve }))
    const refused = clientWith(() => Response.json({ message: "No existe." }, { status: 400 }))
    await expect(refused.client.setObsidianFolder("C:/no")).resolves.toEqual({
      ok: false,
      message: "No existe.",
    })
  })

  it("refuses an unknown action without a request and explains a failure", async () => {
    const { client, requests } = clientWith(() => new Response("no", { status: 500 }))
    await expect(client.change("approve")).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
    await expect(client.status()).resolves.toMatchObject({ ok: false })
  })
})
