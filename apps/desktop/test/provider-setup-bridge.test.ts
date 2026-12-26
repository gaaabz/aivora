import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { PROVIDER_SETUP_CHANGE_CHANNEL, PROVIDER_SETUP_CHANNEL } from "../src/channels.ts"
import { createProviderSetupClient } from "../src/provider-setup.ts"

const INSTALL = { action: "install", driver: "codex" } as const

describe("the provider setup bridge", () => {
  it("uses two fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => void calls.push(args))
    await bridge.providerSetup()
    await bridge.changeProviderSetup(INSTALL)
    expect(calls).toEqual([[PROVIDER_SETUP_CHANNEL], [PROVIDER_SETUP_CHANGE_CHANNEL, INSTALL]])
  })

  it("sends only a known command to the backend", async () => {
    const requests: { url: string; body: unknown }[] = []
    const client = createProviderSetupClient({
      baseUrl: () => "http://127.0.0.1:1",
      token: () => "launch-token",
      origin: () => "http://localhost:5173",
      fetch: (async (url: URL, init?: RequestInit) => {
        requests.push({ url: url.href, body: init?.body })
        return Response.json({ providers: [] })
      }) as typeof fetch,
    })
    await expect(client.change({ ...INSTALL, extra: 1 })).resolves.toEqual({
      ok: true,
      providers: [],
    })
    expect(requests).toEqual([
      { url: "http://127.0.0.1:1/providers/setup", body: JSON.stringify(INSTALL) },
    ])
    for (const command of [undefined, { action: "remove", driver: "codex" }, { action: "code" }]) {
      await expect(client.change(command)).resolves.toMatchObject({ ok: false })
    }
    expect(requests).toHaveLength(1)
  })
})
