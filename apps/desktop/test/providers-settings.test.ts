import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderSettings } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createBridge } from "../src/bridge.ts"
import { PROVIDERS_SETTINGS_GET_CHANNEL, PROVIDERS_SETTINGS_SET_CHANNEL } from "../src/channels.ts"
import { createSecretsStore, type SecretCipher } from "../src/provider-env-store.ts"
import { createProviderSettingsClient } from "../src/providers-settings.ts"

function fakeCipher(available = true): SecretCipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, "utf8"),
    decryptString: (cipher) => cipher.toString("utf8").slice(4),
  }
}

const SECRET = "hunter2-very-secret"

interface Recorded {
  method: string
  url: string
  headers: Record<string, string>
  body: unknown
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "aivora-settings-"))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function setup(
  options: {
    available?: boolean
    answer?: (request: Recorded) => Response | Promise<Response>
    baseUrl?: string | undefined
  } = {},
) {
  const requests: Recorded[] = []
  const cipher = fakeCipher(options.available ?? true)
  const store = createSecretsStore({ filePath: join(dir, "providers-secrets.json"), cipher })
  const client = createProviderSettingsClient({
    baseUrl: () => ("baseUrl" in options ? options.baseUrl : "http://127.0.0.1:4000"),
    token: () => "launch-token",
    origin: () => "http://localhost:5173",
    store,
    fetch: (async (url: URL | string, init?: RequestInit) => {
      const request: Recorded = {
        method: init?.method ?? "GET",
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      }
      requests.push(request)
      if (options.answer) return options.answer(request)
      if (request.url.endsWith("/providers/secrets")) return new Response(null, { status: 204 })
      return Response.json(request.body ?? readView())
    }) as typeof fetch,
  })
  return { client, requests, store }
}

function readView(): ProviderSettings {
  return {
    version: 1,
    providers: {
      claude: {
        environment: [
          { name: "API_KEY", sensitive: true, configured: false },
          { name: "PLAIN", sensitive: false, value: "x" },
        ],
      },
    },
  }
}

const WITH_SECRET: ProviderSettings = {
  version: 1,
  providers: {
    claude: {
      binaryPath: "claude",
      environment: [
        { name: "API_KEY", sensitive: true, value: SECRET },
        { name: "PLAIN", sensitive: false, value: "x" },
      ],
    },
  },
}

describe("the provider settings channels", () => {
  it("uses two fixed channels and the bridge forwards one request each", async () => {
    expect(PROVIDERS_SETTINGS_GET_CHANNEL).toBe("aivora:providers-settings-get")
    expect(PROVIDERS_SETTINGS_SET_CHANNEL).toBe("aivora:providers-settings-set")
    const calls: { channel: string; args: unknown[] }[] = []
    const bridge = createBridge(async (channel, ...args) => {
      calls.push({ channel, args })
      return { ok: true }
    })
    await bridge.getProviderSettings()
    await bridge.setProviderSettings(WITH_SECRET)
    expect(calls).toEqual([
      { channel: PROVIDERS_SETTINGS_GET_CHANNEL, args: [] },
      {
        channel: PROVIDERS_SETTINGS_SET_CHANNEL,
        args: [
          {
            version: 1,
            instances: {
              claude: {
                driver: "claude",
                config: { binaryPath: "claude" },
                environment: [
                  { name: "API_KEY", sensitive: true, value: SECRET },
                  { name: "PLAIN", sensitive: false, value: "x" },
                ],
              },
            },
            providers: {
              claude: {
                binaryPath: "claude",
                environment: [
                  { name: "API_KEY", sensitive: true, value: SECRET },
                  { name: "PLAIN", sensitive: false, value: "x" },
                ],
              },
            },
          },
        ],
      },
    ])
  })

  it("rejects wrong-type arguments in the bridge without invoking main", async () => {
    const calls: unknown[] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
    })
    const set = bridge.setProviderSettings as (settings: unknown) => Promise<unknown>
    for (const bad of [
      undefined,
      "settings",
      42,
      { version: 2, providers: {} },
      { version: 1, providers: { gemini: {} } },
      { version: 1, providers: { claude: { enabled: "yes" } } },
      { version: 1, providers: { claude: { environment: [{ name: "A", sensitive: "no" }] } } },
    ]) {
      await expect(set(bad)).rejects.toThrow(TypeError)
    }
    expect(calls).toEqual([])
  })

  it("the bridge rejection never echoes a value", async () => {
    const bridge = createBridge(async () => undefined)
    const set = bridge.setProviderSettings as (settings: unknown) => Promise<unknown>
    const error = await set({
      version: 1,
      providers: {
        claude: { enabled: SECRET, environment: [{ name: "A", sensitive: true, value: SECRET }] },
      },
    }).catch((caught: unknown) => caught)
    expect(String((error as Error).message)).not.toContain(SECRET)
  })
})

describe("main's provider settings client", () => {
  it("gets with the launch bearer and origin and reports configured from the store", async () => {
    const { client, requests, store } = setup({
      answer: () =>
        Response.json({
          version: 1,
          providers: {
            claude: {
              environment: [
                { name: "API_KEY", sensitive: true, configured: false },
                { name: "OTHER", sensitive: true, configured: true },
                { name: "PLAIN", sensitive: false, value: "x" },
              ],
            },
          },
        }),
    })
    const prepared = await store.prepare({
      version: 1,
      providers: { claude: { environment: [{ name: "API_KEY", sensitive: true, value: SECRET }] } },
    })
    if (!prepared.ok) throw new Error("prepare")
    await prepared.commit()

    const outcome = await client.get()
    expect(requests[0]).toMatchObject({
      method: "GET",
      url: "http://127.0.0.1:4000/providers/settings",
      headers: { authorization: "Bearer launch-token", origin: "http://localhost:5173" },
    })
    const environment = [
      { name: "API_KEY", sensitive: true, value: "", valueRedacted: true, configured: true },
      { name: "OTHER", sensitive: true, value: "", valueRedacted: true, configured: false },
      { name: "PLAIN", sensitive: false, value: "x" },
    ]
    expect(outcome).toEqual({
      ok: true,
      settings: {
        version: 1,
        instances: { claude: { driver: "claude", environment } },
        providers: { claude: { environment } },
      },
    })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
  })

  it("never returns a sensitive value even if the backend sent one", async () => {
    const { client } = setup({
      answer: () =>
        Response.json({
          version: 1,
          providers: {
            claude: { environment: [{ name: "API_KEY", sensitive: true, value: SECRET }] },
          },
        }),
    })
    const outcome = await client.get()
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(outcome).toMatchObject({ ok: true })
  })

  it("sets: strips sensitive values, puts settings then the map, stores ciphertext", async () => {
    const { client, requests } = setup()
    const outcome = await client.set(WITH_SECRET)
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "PUT http://127.0.0.1:4000/providers/settings",
      "PUT http://127.0.0.1:4000/providers/secrets",
    ])
    expect(requests[0]?.headers).toMatchObject({
      authorization: "Bearer launch-token",
      origin: "http://localhost:5173",
    })
    expect(JSON.stringify(requests[0]?.body)).not.toContain(SECRET)
    const strippedEnvironment = [
      { name: "API_KEY", sensitive: true },
      { name: "PLAIN", sensitive: false, value: "x" },
    ]
    expect(requests[0]?.body).toEqual({
      version: 1,
      instances: {
        claude: {
          driver: "claude",
          config: { binaryPath: "claude" },
          environment: strippedEnvironment,
        },
      },
      providers: { claude: { binaryPath: "claude", environment: strippedEnvironment } },
    })
    expect(requests[1]?.body).toEqual({
      instances: { claude: { API_KEY: SECRET } },
      providers: { claude: { API_KEY: SECRET } },
    })
    expect(outcome).toMatchObject({ ok: true })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(await readdir(dir)).toEqual(["providers-secrets.json"])
  })

  it("sets: a sensitive entry without value keeps the stored one", async () => {
    const { client, requests } = setup()
    await client.set(WITH_SECRET)
    requests.length = 0
    await client.set({
      version: 1,
      providers: { claude: { environment: [{ name: "API_KEY", sensitive: true }] } },
    })
    expect(requests[1]?.body).toEqual({
      instances: { claude: { API_KEY: SECRET } },
      providers: { claude: { API_KEY: SECRET } },
    })
  })

  it("sets: a removed sensitive entry deletes its stored value", async () => {
    const { client, requests } = setup()
    await client.set(WITH_SECRET)
    requests.length = 0
    await client.set({ version: 1, providers: { claude: { environment: [] } } })
    expect(requests[1]?.body).toEqual({ instances: {}, providers: {} })
  })

  it("sets: encryption unavailable rejects, writes nothing and sends nothing", async () => {
    const { client, requests } = setup({ available: false })
    const outcome = await client.set(WITH_SECRET)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: "encryption_unavailable" } })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(requests).toEqual([])
    expect(await readdir(dir)).toEqual([])
  })

  it("sets: settings without sensitive values work when encryption is unavailable", async () => {
    const { client } = setup({ available: false })
    const outcome = await client.set({
      version: 1,
      providers: { codex: { binaryPath: "codex" } },
    })
    expect(outcome).toMatchObject({ ok: true })
  })

  it("sets: malformed settings are refused with no request and no value in the message", async () => {
    const { client, requests } = setup()
    for (const bad of [undefined, "x", { version: 1, providers: { gemini: {} } }]) {
      await expect(client.set(bad)).resolves.toMatchObject({
        ok: false,
        refusal: { code: "malformed_request" },
      })
    }
    const outcome = await client.set({
      version: 1,
      providers: { claude: { enabled: SECRET } },
    })
    expect(outcome).toMatchObject({ ok: false, refusal: { code: "malformed_request" } })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(requests).toEqual([])
  })

  it("sets: a backend refusal leaves the stored file untouched and echoes no value", async () => {
    const { client, requests } = setup({
      answer: () => new Response(`bad ${SECRET}`, { status: 400 }),
    })
    const outcome = await client.set(WITH_SECRET)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: "settings_failed" } })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(requests).toHaveLength(1)
    expect(await readdir(dir)).toEqual([])
  })

  it("answers no_backend before the backend has started", async () => {
    const { client } = setup({ baseUrl: undefined })
    await expect(client.get()).resolves.toMatchObject({
      ok: false,
      refusal: { code: "no_backend" },
    })
    await expect(client.set(WITH_SECRET)).resolves.toMatchObject({
      ok: false,
      refusal: { code: "no_backend" },
    })
  })

  it("pushes the decrypted map once with PUT /providers/secrets", async () => {
    const { client, requests, store } = setup()
    const prepared = await store.prepare(WITH_SECRET)
    if (!prepared.ok) throw new Error("prepare")
    await prepared.commit()
    await expect(client.pushSecrets()).resolves.toEqual({ ok: true })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      method: "PUT",
      url: "http://127.0.0.1:4000/providers/secrets",
      body: {
        instances: { claude: { API_KEY: SECRET } },
        providers: { claude: { API_KEY: SECRET } },
      },
    })
  })

  it("a failed push reports a refusal without any value", async () => {
    const { client, store } = setup({
      answer: () => new Response(`bad ${SECRET}`, { status: 500 }),
    })
    const prepared = await store.prepare(WITH_SECRET)
    if (!prepared.ok) throw new Error("prepare")
    await prepared.commit()
    const outcome = await client.pushSecrets()
    expect(outcome).toMatchObject({ ok: false })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
  })

  it("sets: an unreadable stored file refuses the save and stays untouched", async () => {
    const { client, requests } = setup()
    await mkdir(join(dir, "providers-secrets.json"))
    const outcome = await client.set(WITH_SECRET)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: "settings_failed" } })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(requests).toEqual([])
    expect((await stat(join(dir, "providers-secrets.json"))).isDirectory()).toBe(true)
  })

  it("sets: a corrupt stored file refuses the save and stays untouched", async () => {
    const { client, requests } = setup()
    await writeFile(join(dir, "providers-secrets.json"), "not json")
    const outcome = await client.set(WITH_SECRET)
    expect(outcome).toMatchObject({ ok: false, refusal: { code: "settings_failed" } })
    expect(JSON.stringify(outcome)).not.toContain(SECRET)
    expect(requests).toEqual([])
    expect(await readFile(join(dir, "providers-secrets.json"), "utf8")).toBe("not json")
  })

  it("sets: overlapping saves are serialized and both values persist", async () => {
    const { client, store } = setup({
      answer: async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        if (request.url.endsWith("/providers/secrets")) return new Response(null, { status: 204 })
        return Response.json(request.body)
      },
    })
    const first = client.set({
      version: 1,
      providers: { claude: { environment: [{ name: "A", sensitive: true, value: "a" }] } },
    })
    const second = client.set({
      version: 1,
      providers: {
        claude: { environment: [{ name: "A", sensitive: true }] },
        codex: { environment: [{ name: "B", sensitive: true, value: "b" }] },
      },
    })
    const outcomes = await Promise.all([first, second])
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true])
    await expect(store.decrypted()).resolves.toEqual({
      instances: { claude: { A: "a" }, codex: { B: "b" } },
      providers: { claude: { A: "a" }, codex: { B: "b" } },
    })
    expect(await readdir(dir)).toEqual(["providers-secrets.json"])
  })
})
