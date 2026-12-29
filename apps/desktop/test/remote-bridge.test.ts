import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { REMOTE_CHANGE_CHANNEL, REMOTE_STATUS_CHANNEL } from "../src/channels.ts"
import { createRemoteClient } from "../src/remote.ts"

function clientWith(answer: () => Response) {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const client = createRemoteClient({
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

describe("the remote access bridge", () => {
  it("uses fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => void calls.push(args))
    await bridge.remoteStatus()
    await bridge.changeRemote({ action: "enable" })
    expect(calls).toEqual([[REMOTE_STATUS_CHANNEL], [REMOTE_CHANGE_CHANNEL, { action: "enable" }]])
  })

  it("sends only valid commands and shows the reason of a refusal", async () => {
    const refusal = { ok: false, message: "Falta Tailscale." }
    const { client, requests } = clientWith(() => Response.json(refusal, { status: 409 }))
    await expect(client.change({ action: "open_everything" })).resolves.toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
    await expect(client.change({ action: "enable", extra: 1 })).resolves.toEqual(refusal)
    expect(requests[0]).toMatchObject({
      url: "http://127.0.0.1:1/remote",
      init: { method: "POST", body: '{"action":"enable"}' },
    })
  })
})
