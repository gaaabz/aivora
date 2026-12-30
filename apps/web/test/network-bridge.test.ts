import { isDeepStrictEqual } from "node:util"
import { isTerminalRunStatus, type TurnItem } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RequestBroker } from "../../backend/src/providers/request-broker.ts"
import { SessionOrchestrator } from "../../backend/src/session/orchestrator.ts"
import { StateStore } from "../../backend/src/session/state-store.ts"
import { FakeAdapter, SELECTION } from "../../backend/test/lib/fake-provider.ts"
import { ADDRESS, launchRemote, type RemoteAivora } from "../../backend/test/lib/remote.ts"
import { waitFor } from "../../backend/test/lib/scripted-peer.ts"
import { LISTENING, type LiveListening, withFrame } from "../src/chat/live-session"
import { createNetworkBridge, ONLY_ON_COMPUTER } from "../src/remote/network-bridge"

const WINDOW = 12
const ACCEPTED = {
  ok: true,
  stopReason: "accepted",
  status: "starting",
  runId: expect.any(String),
  usage: { tokens: 0, costUsd: 0 },
}

let adapter: FakeAdapter
let orchestrator: SessionOrchestrator
let aivora: RemoteAivora
const devices: Device[] = []

interface Device {
  readonly bridge: ReturnType<typeof createNetworkBridge>
  readonly unauthorized: ReturnType<typeof vi.fn>
  readonly trouble: ReturnType<typeof vi.fn>
  readonly network: {
    up: boolean
    lostAnswers: number
    prompts: number
    cursors: (string | null)[]
  }
  readonly seqs: number[]
  readonly snapshots: number[]
  state: LiveListening
  cut(): void
  wake(): void
}

async function device(): Promise<Device> {
  const { key } = await aivora.pair()
  let line = new AbortController()
  let wake: (networkChanged: boolean) => void = () => undefined
  const network: Device["network"] = { up: true, lostAnswers: 0, prompts: 0, cursors: [] }
  const viaNetwork: typeof fetch = async (input, init) => {
    if (!network.up) throw new TypeError("offline")
    const url = new URL(String(input))
    expect(url.origin).toBe(ADDRESS)
    expect(url.href).not.toContain(key)
    const headers = new Headers(init?.headers)
    if (url.pathname === "/session/events") network.cursors.push(headers.get("last-event-id"))
    if (url.pathname === "/session/prompt") network.prompts += 1
    headers.set("origin", ADDRESS)
    const signals = [line.signal, ...(init?.signal ? [init.signal] : [])]
    const response = await fetch(`http://127.0.0.1:${aivora.port}${url.pathname}${url.search}`, {
      ...init,
      headers,
      signal: AbortSignal.any(signals),
    })
    if (init?.method === "POST" && network.lostAnswers > 0) {
      network.lostAnswers -= 1
      throw new TypeError("the answer was lost")
    }
    return response
  }
  const unauthorized = vi.fn()
  const trouble = vi.fn()
  const one: Device = {
    bridge: createNetworkBridge({
      origin: ADDRESS,
      key,
      fetch: viaNetwork,
      onUnauthorized: unauthorized,
      onTrouble: trouble,
      retryMs: [1],
      onWake: (listener) => {
        wake = listener
        return () => undefined
      },
    }),
    unauthorized,
    trouble,
    network,
    seqs: [],
    snapshots: [],
    state: LISTENING,
    cut() {
      network.up = false
      line.abort()
      line = new AbortController()
    },
    wake: () => wake(true),
  }
  devices.push(one)
  return one
}

async function follow(one: Device): Promise<void> {
  const outcome = await one.bridge.session.follow((frame) => {
    if (frame.type === "provider-event") one.seqs.push(frame.event.seq)
    if (frame.type === "provider-snapshot") one.snapshots.push(frame.state.lastSeq)
    one.state = withFrame(one.state, frame)
  })
  expect(outcome).toEqual({ ok: true })
}

const upToDate = (one: Device): boolean =>
  one.state.provider.lastSeq === orchestrator.snapshot().seq

const byId = (items: readonly TurnItem[]): readonly TurnItem[] =>
  [...items].sort((a, b) => a.id.localeCompare(b.id))

function sameChat(one: Device): boolean {
  const { items } = JSON.parse(JSON.stringify(orchestrator.snapshot())) as { items: TurnItem[] }
  return upToDate(one) && isDeepStrictEqual(byId(one.state.provider.items), byId(items))
}

const ended = (): boolean =>
  orchestrator.snapshot().runs.every(({ status }) => isTerminalRunStatus(status))

const starts = (): number => adapter.calls.filter((call) => /^(start|turn):/.test(call)).length

async function boot(answerWithinMs = 10_000): Promise<void> {
  const broker = new RequestBroker()
  adapter = new FakeAdapter(broker)
  orchestrator = new SessionOrchestrator({
    adapters: { claude: adapter },
    broker,
    store: new StateStore({ selection: SELECTION }),
    cwd: process.cwd(),
    eventWindow: WINDOW,
  })
  aivora = await launchRemote({ orchestrator, answerWithinMs })
}

async function shutdown(): Promise<void> {
  for (const { bridge } of devices.splice(0)) await bridge.session.stop()
  await orchestrator.close()
  await aivora.close()
}

beforeEach(() => boot())

afterEach(() => shutdown())

describe("the chat over the network", () => {
  it("is the same on two devices, and either one answers or stops", async () => {
    const [one, two] = [await device(), await device()]
    await follow(one)
    await follow(two)
    expect(await one.bridge.session.prompt("hola")).toEqual(ACCEPTED)
    await waitFor("both chats", () => starts() === 1 && upToDate(one) && upToDate(two))

    adapter.openApproval("ask-1")
    await waitFor("the question", () => upToDate(one) && upToDate(two))
    const answer = { requestId: "ask-1", decision: "accept" } as const
    const answers = await Promise.all([
      one.bridge.session.respond(answer),
      two.bridge.session.respond(answer),
    ])
    expect(answers).toContainEqual({ ok: true })
    expect(answers).toContainEqual({
      ok: false,
      refusal: { code: "already_resolved", message: expect.any(String) },
    })

    const stops = await Promise.all([
      one.bridge.session.interrupt(),
      two.bridge.session.interrupt(),
    ])
    expect(stops).toContainEqual({ ok: true, runId: expect.any(String) })
    expect(adapter.calls.filter((call) => call === "interrupt")).toHaveLength(1)
    await waitFor("the same end", () => ended() && sameChat(one) && sameChat(two))
  })

  it("resumes after a cut where it was, without repeating an event", async () => {
    const one = await device()
    await follow(one)
    expect(await one.bridge.session.prompt("hola")).toEqual(ACCEPTED)
    await waitFor("the first events", () => starts() === 1 && upToDate(one))
    const seen = one.seqs.at(-1)

    one.cut()
    adapter.finish()
    await waitFor("events that were missed", () => orchestrator.snapshot().seq > (seen ?? 0))
    one.network.up = true
    await waitFor("the missed events", () => ended() && sameChat(one))

    expect(one.network.cursors.at(-1)).toBe(String(seen))
    expect(one.snapshots).toEqual([])
    expect(one.seqs).toEqual(one.seqs.map((_, index) => index + 1))
  })

  it("loads the chat again when the missed events are gone", async () => {
    const one = await device()
    await follow(one)
    expect(await one.bridge.session.prompt("hola")).toEqual(ACCEPTED)
    await waitFor("the first events", () => starts() === 1 && upToDate(one))

    one.cut()
    const at = orchestrator.snapshot().seq
    for (let index = 0; index <= WINDOW; index += 1) {
      adapter.hub.emit("main", { type: "item.delta", itemId: "answer-1", delta: "!" })
    }
    await waitFor("more events than the window", () => orchestrator.snapshot().seq > at + WINDOW)
    one.network.up = true
    one.wake()
    await waitFor("the whole chat", () => one.snapshots.length === 1 && sameChat(one))
  })

  it("sends a message once when its answer is lost on the way", async () => {
    const one = await device()
    await follow(one)
    one.network.lostAnswers = 1
    expect(await one.bridge.session.prompt("hola")).toEqual(ACCEPTED)
    await waitFor("the run", () => starts() === 1 && upToDate(one))
    const messages = orchestrator.snapshot().items.filter(({ type }) => type === "user_message")
    expect(messages).toHaveLength(1)
    expect(orchestrator.snapshot().runs).toHaveLength(1)
  })

  it("waits for an answer that takes long, while the computer says it is working", async () => {
    await shutdown()
    await boot(1)
    const one = await device()
    await follow(one)
    expect(await one.bridge.session.prompt("hola")).toMatchObject({ ok: true })
    await waitFor("the run", () => starts() === 1 && upToDate(one))

    let release: () => void = () => undefined
    const slow = new Promise<void>((resolve) => {
      release = resolve
    })
    const steer = vi.fn(() => slow)
    adapter.steer = steer
    const before = one.network.prompts
    const sent = one.bridge.session.prompt("más corto", undefined, { dispatch: "steer" })
    await waitFor("more requests than attempts", () => one.network.prompts > before + 5)
    release()
    expect(await sent).toMatchObject({ ok: true, stopReason: "steered" })
    expect(steer).toHaveBeenCalledTimes(1)
  })

  it("says that the computer did not answer, instead of hanging", async () => {
    const one = await device()
    one.network.up = false
    expect(await one.bridge.session.prompt("hola")).toMatchObject({
      ok: false,
      refusal: { code: "backend_unreachable" },
    })
    expect(starts()).toBe(0)
    expect(one.trouble).toHaveBeenCalled()
  })

  it("reports trouble when the open chat is cut, and not when it is closed", async () => {
    const one = await device()
    await follow(one)
    await waitFor("the open chat", () => one.network.cursors.length === 1)
    expect(one.trouble).not.toHaveBeenCalled()
    one.cut()
    await waitFor("the trouble", () => one.trouble.mock.calls.length > 0)

    const other = await device()
    await follow(other)
    await other.bridge.session.stop()
    expect(other.trouble).not.toHaveBeenCalled()
  })
})

describe("the rest of the bridge", () => {
  it("reads and saves the clients of the computer", async () => {
    const { bridge } = await device()
    const draft = { name: "Casa Lima", initials: "CL", color: "#112233", brandNotes: "" }
    expect(await bridge.saveClient(draft)).toMatchObject({ ok: true })
    expect(await bridge.listClients()).toMatchObject({
      ok: true,
      clients: [{ name: "Casa Lima" }],
    })
  })

  it("explains what only exists on the computer", async () => {
    const { bridge, network } = await device()
    network.up = false
    for (const ask of [
      () => bridge.browser.open(),
      () => bridge.listVault(),
      () => bridge.getProviderSettings(),
      () => bridge.providerSetup(),
      () => bridge.remoteStatus(),
      () => bridge.appUpdate(),
      () => bridge.changeMemory("install"),
      () => bridge.changeVideoSuite("install"),
      () => bridge.chooseFolder(),
      () => bridge.openClientFolder("ca"),
    ]) {
      await expect(ask()).rejects.toThrow(ONLY_ON_COMPUTER)
    }
  })

  it("leaves when the device is revoked", async () => {
    const one = await device()
    await follow(one)
    const status = await aivora.remote.status()
    await aivora.remote.run({ action: "revoke", id: status.devices[0]?.id ?? "" })
    await waitFor("the way out", () => one.unauthorized.mock.calls.length > 0)
  })
})
