import { mkdtempSync } from "node:fs"
import { createServer, request as httpRequest, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  REMOTE_PAGE_PATH,
  REMOTE_PAIR_PATH,
  REMOTE_PATH,
  REMOTE_SESSION_PATH,
  type RemoteCommand,
  type RemoteOutcome,
  type RemotePairing,
  type RemotePermission,
} from "@aivora/contracts"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ClientsStore } from "../src/clients/clients-store.ts"
import { closeDatabases, readRecord } from "../src/database.ts"
import {
  CODE_LIFE_MS,
  PAIR_ATTEMPTS,
  PAIR_WINDOW_MS,
  REMOTE_RECORD,
  RemoteAccess,
  SESSION_IDLE_MS,
} from "../src/remote/remote-access.ts"
import { ROUTE_ACCESS, type RouteMethod } from "../src/remote/route-access.ts"
import { createTailscale } from "../src/remote/tailscale.ts"
import { type BackendServer, startServer } from "../src/server.ts"
import { SessionThreads } from "../src/session/threads.ts"
import { removeData } from "./lib/database.ts"
import { FAKE_HOST, type FakeTailscale, fakeTailscale, publishedPort } from "./lib/tailscale.ts"

const TOKEN = "launch-token-for-tests"
const ORIGIN = "http://127.0.0.1:5173"
const ADDRESS = `https://${FAKE_HOST}:8444`

const dirs: string[] = []
const running: { remote: RemoteAccess; server: BackendServer }[] = []

interface Aivora {
  readonly remote: RemoteAccess
  readonly server: BackendServer
  readonly tailscale: FakeTailscale
  readonly clients: ClientsStore
  readonly dir: string
  readonly clock: { now: number }
}

async function launch(
  options: {
    dir?: string
    tailscale?: FakeTailscale
    clock?: { now: number }
    orchestrator?: SessionThreads
  } = {},
): Promise<Aivora> {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "aivora-remote-"))
  if (!dirs.includes(dir)) dirs.push(dir)
  const tailscale = options.tailscale ?? fakeTailscale()
  const clock = options.clock ?? { now: Date.now() }
  const clients = new ClientsStore({ dir })
  const remote = new RemoteAccess({
    dir,
    clients,
    tailscale: createTailscale(tailscale.run),
    now: () => clock.now,
  })
  const server = await startServer({
    token: TOKEN,
    allowedOrigins: [ORIGIN],
    clients,
    remote,
    ...(options.orchestrator === undefined ? {} : { orchestrator: options.orchestrator }),
  })
  running.push({ remote, server })
  return { remote, server, tailscale, clients, dir, clock }
}

async function quit(aivora: Aivora): Promise<void> {
  running.splice(
    running.findIndex(({ remote }) => remote === aivora.remote),
    1,
  )
  await aivora.remote.close()
  await aivora.server.close()
}

afterEach(async () => {
  for (const { remote, server } of running.splice(0)) {
    await remote.close()
    await server.close()
  }
  for (const dir of dirs.splice(0)) removeData(dir)
  vi.restoreAllMocks()
})

interface Call {
  readonly key?: string
  readonly origin?: string
  readonly body?: unknown
}

function send(port: number, method: string, path: string, { key, origin, body }: Call = {}) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
          ...(origin === undefined ? {} : { origin }),
        },
      },
      resolve,
    )
    request.on("error", reject)
    request.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

async function call(port: number, method: string, path: string, options: Call = {}) {
  const response = await send(port, method, path, options)
  let text = ""
  for await (const chunk of response) text += String(chunk)
  return { status: response.statusCode ?? 0, text }
}

async function change(aivora: Aivora, command: RemoteCommand) {
  const outcome = await aivora.remote.run(command)
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome
}

async function newCode(
  aivora: Aivora,
  permission: RemotePermission = "device",
  clients: readonly string[] = [],
) {
  const { code } = await change(aivora, {
    action: "create_code",
    name: "Prueba",
    permission,
    clients,
  })
  if (code === undefined) throw new Error("no code")
  return code
}

const redeem = (aivora: Aivora, code: string) =>
  call(publishedPort(aivora.tailscale), "POST", REMOTE_PAIR_PATH, {
    origin: ADDRESS,
    body: { code },
  })

async function pair(
  aivora: Aivora,
  permission: RemotePermission = "device",
  clients: readonly string[] = [],
): Promise<RemotePairing> {
  const { code } = await newCode(aivora, permission, clients)
  const answer = await redeem(aivora, code)
  expect(answer.status).toBe(200)
  return JSON.parse(answer.text) as RemotePairing
}

const session = (aivora: Aivora, key?: string) =>
  call(
    publishedPort(aivora.tailscale),
    "GET",
    REMOTE_SESSION_PATH,
    key === undefined ? {} : { key },
  )

const CLIENT = { name: "Casa Lima", initials: "CL", color: "#112233", brandNotes: "notas privadas" }

const INTERFACE_ROUTES = [
  "GET /",
  "GET /apple-touch-icon.png",
  "GET /icon-192.png",
  "GET /icon-512.png",
  "GET /icon-maskable-512.png",
  "GET /manifest.webmanifest",
  "GET /sw.js",
]
const DEVICE_ROUTES = [
  ...INTERFACE_ROUTES,
  "GET /assets/",
  "GET /brand",
  "GET /brand/fonts",
  "GET /clients",
  "GET /healthz",
  "GET /library",
  "GET /library/files",
  "GET /lotes",
  "GET /memory",
  "GET /mentions/commands",
  "GET /mentions/files",
  "GET /providers",
  "GET /publications",
  "GET /remote/session",
  "GET /routines",
  "GET /session/attachments",
  "GET /session/events",
  "GET /tasks",
  "GET /video",
  "GET /vincular",
  "POST /brand",
  "POST /brand/fonts",
  "POST /dictation",
  "POST /library",
  "POST /library/files",
  "POST /library/photo",
  "POST /lotes",
  "POST /media/ticket",
  "POST /memory/entries",
  "POST /publications",
  "POST /remote/pair",
  "POST /routines",
  "POST /session/archive",
  "POST /session/delete",
  "POST /session/force-stop",
  "POST /session/interrupt",
  "POST /session/prompt",
  "POST /session/queue/cancel",
  "POST /session/queue/edit",
  "POST /session/queue/promote",
  "POST /session/queue/resume",
  "POST /session/requests/respond",
  "POST /tasks",
  "PUT /clients",
]
const PUBLIC_ROUTES = [
  ...INTERFACE_ROUTES,
  "GET /assets/",
  "GET /vincular",
  "POST /remote/pair",
].sort()
const PERSON_ROUTES = [...PUBLIC_ROUTES, "GET /remote/session"].sort()
const TICKET_ROUTES = ["GET /media"]
const CLOSED_ROUTES = [
  "GET /audit",
  "GET /providers/settings",
  "GET /providers/setup",
  "GET /remote",
  "POST /brand/posts",
  "POST /client-folders",
  "POST /memory",
  "POST /providers/refresh",
  "POST /providers/setup",
  "POST /remote",
  "POST /tools/call",
  "POST /video",
  "PUT /memory/obsidian",
  "PUT /providers/secrets",
  "PUT /providers/settings",
]

const METHODS: readonly RouteMethod[] = ["GET", "POST", "PUT"]

describe("every route, with each permission and without one", () => {
  it("has a decision for each route, written here too", () => {
    const decided = Object.entries(ROUTE_ACCESS).flatMap(([path, rule]) =>
      Object.keys(rule).map((method) => `${method} ${path}`),
    )
    expect(decided.sort()).toEqual([...DEVICE_ROUTES, ...TICKET_ROUTES, ...CLOSED_ROUTES].sort())
  })

  it("accepts only what each permission allows", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const clientId = aivora.clients.save(CLIENT)[0]?.id ?? ""
    const device = await pair(aivora, "device")
    const person = await pair(aivora, "person", [clientId])
    const port = publishedPort(aivora.tailscale)

    const accepted = async (key?: string): Promise<string[]> => {
      const routes: string[] = []
      for (const path of [...Object.keys(ROUTE_ACCESS), "/no-existe", "/__proto__"]) {
        for (const method of [...METHODS, "DELETE", "OPTIONS"]) {
          aivora.clock.now += PAIR_WINDOW_MS
          const { status } = await call(port, method, path, key === undefined ? {} : { key })
          if (status !== 401 && status !== 403) routes.push(`${method} ${path}`)
        }
      }
      return routes.sort()
    }

    expect(await accepted(device.key)).toEqual([...DEVICE_ROUTES].sort())
    expect(await accepted(person.key)).toEqual(PERSON_ROUTES)
    expect(await accepted()).toEqual(PUBLIC_ROUTES)
    expect(await accepted(TOKEN)).toEqual(PUBLIC_ROUTES)
    expect(await accepted(device.installationId)).toEqual(PUBLIC_ROUTES)
    expect(await accepted(device.pairingId)).toEqual(PUBLIC_ROUTES)
  })

  it("does not let another device choose the folder of a client", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { key } = await pair(aivora)
    const port = publishedPort(aivora.tailscale)
    const save = async (draft: unknown) =>
      (await call(port, "PUT", "/clients", { key, body: JSON.stringify(draft) })).status
    const [client] = aivora.clients.save({ ...CLIENT, folder: aivora.dir })
    expect(await save({ ...client, name: "Otro", folder: tmpdir() })).toBe(200)
    expect(aivora.clients.list()[0]).toMatchObject({ name: "Otro", folder: aivora.dir })
    expect(await save({ ...CLIENT, folder: aivora.dir })).toBe(200)
    expect(aivora.clients.list()[1]).not.toHaveProperty("folder")
  })

  it("never takes a session key on the port of the window", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { key } = await pair(aivora)
    for (const path of ["/clients", REMOTE_PATH, REMOTE_SESSION_PATH, REMOTE_PAGE_PATH]) {
      const { status } = await call(aivora.server.port, "GET", path, { key, origin: ORIGIN })
      expect([401, 404], path).toContain(status)
    }
  })

  it("refuses another origin even with a valid key", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { key } = await pair(aivora)
    const port = publishedPort(aivora.tailscale)
    const from = async (origin: string) =>
      (await call(port, "GET", "/clients", { key, origin })).status
    expect(await from("https://evil.example")).toBe(403)
    expect(await from(ORIGIN)).toBe(403)
    expect(await from(ADDRESS)).toBe(200)
  })

  it("tells a person only the names of the chosen clients", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const [chosen] = aivora.clients.save(CLIENT)
    aivora.clients.save({ ...CLIENT, name: "Otro cliente" })
    const person = await pair(aivora, "person", [chosen?.id ?? ""])
    const { text } = await session(aivora, person.key)
    expect(JSON.parse(text)).toEqual({
      installationId: aivora.remote.installationId,
      pairingId: person.pairingId,
      permission: "person",
      clients: [{ id: chosen?.id, name: CLIENT.name }],
    })
  })
})

describe("pairing codes", () => {
  it("travel in the fragment and work once", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { code, url } = await newCode(aivora)
    expect(url).toBe(`${ADDRESS}${REMOTE_PAGE_PATH}#${code}`)
    expect((await redeem(aivora, code.toLowerCase().replace("-", " "))).status).toBe(200)
    const again = await redeem(aivora, code)
    expect(again.status).toBe(400)
    expect(again.text).toContain("ya se usó o venció")
  })

  it("expire, and a new one replaces the previous one", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const first = await newCode(aivora)
    const second = await newCode(aivora)
    expect((await redeem(aivora, first.code)).status).toBe(400)
    aivora.clock.now += CODE_LIFE_MS
    expect((await redeem(aivora, second.code)).status).toBe(400)
    expect((await aivora.remote.status()).codeExpiresAt).toBeUndefined()
  })

  it("stop being accepted after too many attempts, also the right one", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { code } = await newCode(aivora)
    for (let attempt = 0; attempt < PAIR_ATTEMPTS; attempt += 1) {
      expect((await redeem(aivora, "AAAA-AAAA")).status).toBe(400)
    }
    expect((await redeem(aivora, code)).status).toBe(429)
    aivora.clock.now += PAIR_WINDOW_MS
    expect((await redeem(aivora, code)).status).toBe(200)
  })

  it("need remote access and existing clients", async () => {
    const aivora = await launch()
    const command = { action: "create_code", name: "Ana", permission: "person" } as const
    expect((await aivora.remote.run({ ...command, clients: ["c1"] })).ok).toBe(false)
    await change(aivora, { action: "enable" })
    expect((await aivora.remote.run({ ...command, clients: ["c1"] })).ok).toBe(false)
  })

  it("leave neither codes nor keys in the logs or on the disk", async () => {
    const written: string[] = []
    const keep = (chunk: unknown): boolean => {
      written.push(String(chunk))
      return true
    }
    vi.spyOn(process.stderr, "write").mockImplementation(keep)
    vi.spyOn(process.stdout, "write").mockImplementation(keep)
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { code } = await newCode(aivora)
    const answer = await redeem(aivora, code)
    const { key } = JSON.parse(answer.text) as RemotePairing
    aivora.tailscale.serveWorks = false
    await change(aivora, { action: "disable" })
    await aivora.remote.run({ action: "enable" })
    const stored = JSON.stringify(readRecord(aivora.dir, REMOTE_RECORD))
    for (const secret of [code, code.replace("-", ""), key]) {
      expect(stored).not.toContain(secret)
      expect(written.join("")).not.toContain(secret)
    }
    expect(stored).toContain("keyHash")
  })
})

describe("device sessions", () => {
  it("cut the open connections of a revoked device, and only those", async () => {
    const orchestrator = new SessionThreads({
      create: () =>
        ({ follow: () => () => undefined, summary: () => undefined }) as unknown as ReturnType<
          SessionThreads["ensure"]
        >,
    })
    const aivora = await launch({ orchestrator })
    await change(aivora, { action: "enable" })
    const lost = await pair(aivora)
    const kept = await pair(aivora)
    const port = publishedPort(aivora.tailscale)
    const open = async (key: string) => {
      const stream = await send(port, "GET", "/session/events", { key })
      expect(stream.statusCode).toBe(200)
      stream.on("error", () => undefined)
      stream.resume()
      return stream
    }
    const cut = await open(lost.key)
    const alive = await open(kept.key)
    const closed = new Promise<void>((resolve) => cut.once("close", () => resolve()))

    const { status } = await change(aivora, { action: "revoke", id: lost.pairingId })
    await closed
    expect(status.devices.map(({ id }) => id)).toEqual([kept.pairingId])
    expect((await session(aivora, lost.key)).status).toBe(401)
    expect((await session(aivora, kept.key)).status).toBe(200)
    expect(alive.destroyed).toBe(false)
  })

  it("end after 30 days without use", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const { key } = await pair(aivora)
    aivora.clock.now += SESSION_IDLE_MS
    expect((await session(aivora, key)).status).toBe(200)
    aivora.clock.now += SESSION_IDLE_MS + 1
    expect((await session(aivora, key)).status).toBe(401)
    expect((await aivora.remote.status()).devices).toEqual([])
  })
})

describe("the address", () => {
  it("does not exist while remote access is off", async () => {
    const aivora = await launch()
    aivora.remote.start()
    expect(aivora.tailscale.calls).toEqual([])
    expect(await aivora.remote.status()).toMatchObject({ enabled: false, devices: [] })
    expect(aivora.tailscale.web).toEqual({})
  })

  it("closes when it is turned off, and removes only the entry of Aivora", async () => {
    const tailscale = fakeTailscale()
    const others = { Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } } }
    tailscale.web[`${FAKE_HOST}:443`] = others
    tailscale.web[`${FAKE_HOST}:8444`] = others
    const aivora = await launch({ tailscale })
    const { status } = await change(aivora, { action: "enable" })
    expect(status.address).toBe(`https://${FAKE_HOST}:8445`)
    const port = publishedPort(tailscale, 8445)
    await change(aivora, { action: "disable" })
    expect(tailscale.web).toEqual({
      [`${FAKE_HOST}:443`]: others,
      [`${FAKE_HOST}:8444`]: others,
    })
    await expect(call(port, "GET", REMOTE_PAGE_PATH)).rejects.toThrow()
  })

  it("leaves the entry alone when somebody else replaced it", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const others = { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } }
    aivora.tailscale.web[`${FAKE_HOST}:8444`] = others
    await change(aivora, { action: "disable" })
    expect(aivora.tailscale.web).toEqual({ [`${FAKE_HOST}:8444`]: others })
  })

  it("stays the same after a restart, with the same identifier and sessions", async () => {
    const before = await launch()
    await change(before, { action: "enable" })
    const { key } = await pair(before)
    const { dir, tailscale } = before
    await quit(before)
    expect(tailscale.web).toEqual({})
    closeDatabases()

    const after = await launch({ dir, tailscale })
    after.remote.start()
    const status = await after.remote.status()
    expect(status).toMatchObject({ enabled: true, address: ADDRESS })
    expect(status.installationId).toBe(before.remote.installationId)
    expect((await session(after, key)).status).toBe(200)
  })

  it("points to the new port when the previous one is taken", async () => {
    const before = await launch()
    await change(before, { action: "enable" })
    const port = publishedPort(before.tailscale)
    const { dir, tailscale } = before
    await quit(before)
    const squatter = createServer()
    await new Promise<void>((resolve) => squatter.listen(port, "127.0.0.1", resolve))
    tailscale.web[`${FAKE_HOST}:8444`] = {
      Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } },
    }

    const after = await launch({ dir, tailscale })
    const squatted = await after.remote.status()
    expect(squatted).toMatchObject({ enabled: true, tailscale: "busy" })
    delete tailscale.web[`${FAKE_HOST}:8444`]
    after.clock.now += 60_000
    expect((await after.remote.status()).address).toBe(ADDRESS)
    expect(publishedPort(tailscale)).not.toBe((squatter.address() as AddressInfo).port)
    await new Promise((resolve) => squatter.close(resolve))
  })

  it.each([
    ["missing", { installed: false }],
    ["signed_out", { state: "NeedsLogin" }],
    ["stopped", { state: "Stopped" }],
    ["no_https", { https: false }],
  ] as const)("says that Tailscale is %s and stays off", async (expected, problem) => {
    const aivora = await launch({ tailscale: Object.assign(fakeTailscale(), problem) })
    const outcome: RemoteOutcome = await aivora.remote.run({ action: "enable" })
    expect(outcome.ok).toBe(false)
    expect(await aivora.remote.status()).toMatchObject({ enabled: false, tailscale: expected })
    expect(aivora.tailscale.calls.some((line) => line.includes("--bg"))).toBe(false)
  })

  it("stays off when Tailscale did not publish it", async () => {
    const aivora = await launch({
      tailscale: Object.assign(fakeTailscale(), { serveWorks: false }),
    })
    expect((await aivora.remote.run({ action: "enable" })).ok).toBe(false)
    expect((await aivora.remote.status()).enabled).toBe(false)
  })
})

describe("the pairing page", () => {
  it("runs only its own script and sends no referrer", async () => {
    const aivora = await launch()
    await change(aivora, { action: "enable" })
    const page = await send(publishedPort(aivora.tailscale), "GET", REMOTE_PAGE_PATH)
    page.resume()
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'")
    expect(page.headers["referrer-policy"]).toBe("no-referrer")
  })
})
