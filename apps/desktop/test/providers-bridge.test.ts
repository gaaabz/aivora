import { describe, expect, it } from "vitest"
import { createBridge } from "../src/bridge.ts"
import { PROVIDERS_LIST_CHANNEL, PROVIDERS_REFRESH_CHANNEL } from "../src/channels.ts"
import { createProvidersClient } from "../src/providers.ts"

const STATUS = {
  id: "claude",
  displayName: "Claude",
  enabled: true,
  installed: false,
  version: null,
  status: "error",
  auth: "unknown",
  models: [],
  supportedRuntimeModes: [],
  reportsContextWindow: true,
  checkedAt: "2026-01-01T00:00:00.000Z",
}

describe("the providers bridge", () => {
  it("uses two fixed channels, one request each", async () => {
    expect(PROVIDERS_LIST_CHANNEL).toBe("aivora:providers-list")
    expect(PROVIDERS_REFRESH_CHANNEL).toBe("aivora:providers-refresh")
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return { ok: true, providers: [STATUS] }
    })
    expect(typeof bridge.listProviders).toBe("function")
    expect(typeof bridge.refreshProviders).toBe("function")
    await expect(bridge.listProviders()).resolves.toEqual({ ok: true, providers: [STATUS] })
    await bridge.refreshProviders("claude", true)
    await bridge.refreshProviders()
    expect(calls).toEqual([
      { channel: PROVIDERS_LIST_CHANNEL, args: [] },
      { channel: PROVIDERS_REFRESH_CHANNEL, args: ["claude", true] },
      { channel: PROVIDERS_REFRESH_CHANNEL, args: [undefined, undefined] },
    ])
  })
})

describe("main's providers client", () => {
  function clientWith(answer: () => Response) {
    const requests: { url: string; init: RequestInit | undefined }[] = []
    const client = createProvidersClient({
      baseUrl: () => "http://127.0.0.1:4000",
      token: () => "launch-token",
      origin: () => "http://localhost:5173",
      fetch: (async (url: URL | string, init?: RequestInit) => {
        requests.push({ url: String(url), init })
        return answer()
      }) as typeof fetch,
    })
    return { client, requests }
  }

  it("lists with this launch's bearer and the renderer origin", async () => {
    const { client, requests } = clientWith(() => Response.json({ providers: [STATUS] }))
    await expect(client.list()).resolves.toEqual({ ok: true, providers: [STATUS] })
    expect(requests[0]?.url).toBe("http://127.0.0.1:4000/providers")
    expect(requests[0]?.init?.method).toBe("GET")
    expect(requests[0]?.init?.headers).toMatchObject({
      authorization: "Bearer launch-token",
      origin: "http://localhost:5173",
    })
  })

  it("posts a refresh body and refuses malformed arguments without a request", async () => {
    const { client, requests } = clientWith(() => Response.json({ providers: [] }))
    await client.refresh("codex", true)
    expect(requests[0]?.url).toBe("http://127.0.0.1:4000/providers/refresh")
    expect(requests[0]?.init?.body).toBe('{"instanceId":"codex","refreshModels":true}')
    await expect(client.refresh("bad id!")).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    await client.refresh("claude_personal")
    expect(requests[1]?.init?.body).toBe('{"instanceId":"claude_personal"}')
    await expect(client.refresh(undefined, "yes")).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(2)
  })

  it("answers a refusal when the backend refuses", async () => {
    const { client } = clientWith(() => new Response("unauthorized", { status: 401 }))
    await expect(client.list()).resolves.toMatchObject({
      ok: false,
      refusal: { code: "providers_failed" },
    })
  })
})
