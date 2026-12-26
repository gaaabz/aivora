import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderRun, TurnItem, UserMessageItem } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { StateStore } from "../src/session/state-store.ts"
import { removeData } from "./lib/database.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) removeData(dir)
})

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aivora-session-"))
  dirs.push(dir)
  return dir
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

function manualTimers() {
  const tasks = new Map<number, () => void>()
  const delays: number[] = []
  let next = 0
  return {
    delays,
    set: (fn: () => void, ms: number) => {
      delays.push(ms)
      next += 1
      tasks.set(next, fn)
      return next
    },
    clear: (handle: unknown) => {
      tasks.delete(handle as number)
    },
    fire: () => {
      for (const [id, fn] of [...tasks]) {
        tasks.delete(id)
        fn()
      }
    },
  }
}

function build(options: { steer?: boolean; dir?: string; window?: number } = {}) {
  const broker = new RequestBroker()
  const adapter = new FakeAdapter(
    broker,
    options.steer === undefined ? {} : { steer: options.steer },
  )
  const timers = manualTimers()
  const store = new StateStore({
    selection: SELECTION,
    ...(options.dir ? { dir: options.dir } : {}),
  })
  const orchestrator = new SessionOrchestrator({
    adapters: { claude: adapter },
    broker,
    store,
    cwd: process.cwd(),
    timers,
    ...(options.window ? { eventWindow: options.window } : {}),
  })
  return { adapter, broker, timers, store, orchestrator }
}

function accepted(result: { ok: boolean }): {
  runId: string
  status: string
  queuePosition?: number
} {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`)
  return result as never
}

function run(
  orchestrator: SessionOrchestrator,
  id: string,
): ProviderRun & { queuePosition?: number } {
  const found = orchestrator.snapshot().runs.find((candidate) => candidate.id === id)
  if (found === undefined) throw new Error(`no run ${id}`)
  return found
}

function item(orchestrator: SessionOrchestrator, id: string): TurnItem | undefined {
  return orchestrator.snapshot().items.find((candidate) => candidate.id === id)
}

function userMessages(orchestrator: SessionOrchestrator): UserMessageItem[] {
  return orchestrator
    .snapshot()
    .items.filter((candidate): candidate is UserMessageItem => candidate.type === "user_message")
}

describe("tools of a stopped run", () => {
  it("cancels them at once on Stop, and when the run ends", async () => {
    const { adapter, broker, store } = build()
    const cancelled: string[] = []
    const orchestrator = new SessionOrchestrator({
      adapters: { claude: adapter },
      broker,
      store,
      cwd: process.cwd(),
      cancelTools: (threadId) => cancelled.push(threadId),
    })
    await orchestrator.prompt({ text: "one" })
    await settle()
    expect(cancelled).toEqual([])
    const stopping = orchestrator.interrupt()
    expect(cancelled).toEqual(["main"])
    await stopping
    await settle()
    await orchestrator.resume()
    await orchestrator.prompt({ text: "two" })
    await settle()
    const before = cancelled.length
    adapter.finish()
    await settle()
    expect(cancelled.length).toBe(before + 1)
  })
})

describe("S1: queue", () => {
  it("starts the first prompt, queues the next ones in order and starts them one by one", async () => {
    const { adapter, orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    expect(first.status).toBe("starting")
    expect(run(orchestrator, first.runId).status).toBe("running")
    expect(adapter.calls).toEqual(["start:one"])

    const second = accepted(await orchestrator.prompt({ text: "two", dispatch: "queue" }))
    const third = accepted(await orchestrator.prompt({ text: "three" }))
    expect([second.status, second.queuePosition]).toEqual(["queued", 1])
    expect([third.status, third.queuePosition]).toEqual(["queued", 2])
    expect(run(orchestrator, second.runId).queuePosition).toBe(1)

    adapter.finish()
    await settle()
    expect(run(orchestrator, first.runId).status).toBe("completed")
    expect(adapter.calls).toEqual(["start:one", "turn:two:claude-opus-5-5"])
    expect(run(orchestrator, second.runId).status).toBe("running")
    expect(run(orchestrator, third.runId).queuePosition).toBe(1)

    adapter.finish()
    await settle()
    expect(adapter.calls.at(-1)).toBe("turn:three:claude-opus-5-5")
    expect(
      userMessages(orchestrator).map((message) => [message.text, message.inputIntent]),
    ).toEqual([
      ["one", "turn_start"],
      ["two", "queued_turn"],
      ["three", "queued_turn"],
    ])
  })

  it("carries the run provider and instance in every snapshot run", async () => {
    const { adapter, orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.finish()
    await settle()
    expect(run(orchestrator, first.runId)).toMatchObject({
      providerId: "claude",
      instanceId: "claude",
    })
    const snapshots: { runs: readonly ProviderRun[] }[] = []
    const stop = orchestrator.follow(999_999, {
      snapshot: (snapshot) => snapshots.push(snapshot),
      event: () => undefined,
    })
    stop()
    expect(snapshots[0]?.runs.find((candidate) => candidate.id === first.runId)).toMatchObject({
      providerId: "claude",
      instanceId: "claude",
    })
  })

  it("edits and cancels queued runs and renumbers the rest", async () => {
    const { orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    const second = accepted(await orchestrator.prompt({ text: "two" }))
    const third = accepted(await orchestrator.prompt({ text: "three" }))
    expect(await orchestrator.edit(second.runId, "two!")).toEqual({ ok: true })
    expect((item(orchestrator, `${second.runId}:user`) as UserMessageItem).text).toBe("two!")
    expect(await orchestrator.cancel(second.runId)).toEqual({ ok: true })
    expect(run(orchestrator, second.runId).status).toBe("cancelled")
    expect(run(orchestrator, third.runId).queuePosition).toBe(1)
    expect(await orchestrator.cancel(second.runId)).toMatchObject({
      ok: false,
      code: "run_not_queued",
    })
    expect(await orchestrator.edit("missing", "x")).toMatchObject({
      ok: false,
      code: "run_not_found",
    })
  })
})

describe("one run namespace", () => {
  it("rewrites adapter run ids, drops adapter user messages and applies deltas", async () => {
    const { orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    const snapshot = orchestrator.snapshot()
    expect(snapshot.runs.map((candidate) => candidate.id)).toEqual([first.runId])
    expect(snapshot.items.every((candidate) => candidate.runId === first.runId)).toBe(true)
    expect(userMessages(orchestrator)).toHaveLength(1)
    expect(item(orchestrator, "answer-1")).toMatchObject({ text: "hello" })
  })

  it("marks the model switch on the next run and reopens the thread with the new model", async () => {
    const { adapter, orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.finish()
    await settle()
    const next = { ...SELECTION, model: "claude-sonnet-5-5" }
    accepted(await orchestrator.prompt({ text: "two", selection: next }))
    await settle()
    expect(adapter.calls).toEqual(["start:one", "close", "resume:native-1:two"])
    expect(userMessages(orchestrator)[1]?.modelSwitch).toEqual({ previous: SELECTION, next })
    expect(userMessages(orchestrator)[0]?.modelSwitch).toBeUndefined()
  })
})

describe("S2: steer", () => {
  it("delivers the message to the running turn with inputIntent steer", async () => {
    const { adapter, orchestrator } = build({ steer: true })
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    const steered = accepted(
      await orchestrator.prompt({ text: "change course", dispatch: "steer" }),
    )
    expect(steered.runId).toBe(first.runId)
    expect(adapter.calls).toContain("steer:change course")
    expect(userMessages(orchestrator).at(-1)).toMatchObject({
      text: "change course",
      inputIntent: "steer",
      runId: first.runId,
    })
  })

  it("refuses with steer_unsupported when the adapter cannot steer", async () => {
    const { orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    const before = orchestrator.snapshot().seq
    expect(await orchestrator.prompt({ text: "x", dispatch: "steer" })).toMatchObject({
      ok: false,
      code: "steer_unsupported",
    })
    expect(orchestrator.snapshot().seq).toBe(before)
  })
})

describe("S3: promote", () => {
  it("cancels the queued run, steers its message and renumbers", async () => {
    const { adapter, orchestrator } = build({ steer: true })
    accepted(await orchestrator.prompt({ text: "one" }))
    const second = accepted(await orchestrator.prompt({ text: "two" }))
    const third = accepted(await orchestrator.prompt({ text: "three" }))
    await settle()
    expect(await orchestrator.promote(second.runId)).toEqual({ ok: true })
    expect(adapter.calls).toContain("steer:two")
    expect(run(orchestrator, second.runId).status).toBe("cancelled")
    expect(run(orchestrator, third.runId).queuePosition).toBe(1)
    expect(
      userMessages(orchestrator)
        .filter((message) => message.text === "two")
        .map((message) => message.inputIntent),
    ).toContain("promoted_queued_to_steer")
  })

  it("refuses promote of unknown and non-queued runs and leaves the queue alone", async () => {
    const { orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    const second = accepted(await orchestrator.prompt({ text: "two" }))
    await settle()
    expect(await orchestrator.promote("missing")).toMatchObject({
      ok: false,
      code: "run_not_found",
    })
    expect(await orchestrator.promote(first.runId)).toMatchObject({
      ok: false,
      code: "run_not_queued",
    })
    expect(await orchestrator.promote(second.runId)).toMatchObject({
      ok: false,
      code: "steer_unsupported",
    })
    expect(run(orchestrator, second.runId).status).toBe("queued")
  })
})

describe("S4: interrupt and force stop", () => {
  it("confirms the interrupt, writes the result, cancels requests and holds the queue", async () => {
    const { adapter, broker, orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    const second = accepted(await orchestrator.prompt({ text: "two" }))
    await settle()
    adapter.openApproval("req-1")
    await settle()
    expect(run(orchestrator, first.runId).status).toBe("waiting")
    expect(await orchestrator.interrupt()).toEqual({ ok: true, runId: first.runId })
    await settle()
    expect(adapter.calls).toContain("interrupt")
    expect(run(orchestrator, first.runId).status).toBe("interrupted")
    expect(item(orchestrator, `${first.runId}:interrupt-result`)?.type).toBe("run_interrupt_result")
    expect(broker.state("req-1")).toBe("cancelled")
    expect(run(orchestrator, second.runId).status).toBe("queued")
    expect(adapter.calls.filter((call) => call.startsWith("turn"))).toEqual([])
    expect(await orchestrator.interrupt()).toMatchObject({ ok: false, code: "nothing_to_stop" })
  })

  it("flags unresponsiveAt after 10 s and still writes a late confirmation", async () => {
    const { adapter, timers, orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.mute = true
    await orchestrator.interrupt()
    await settle()
    expect(timers.delays).toEqual([10_000])
    expect(run(orchestrator, first.runId).status).toBe("running")
    expect(item(orchestrator, `${first.runId}:interrupt-request`)).not.toHaveProperty(
      "unresponsiveAt",
    )
    timers.fire()
    expect(item(orchestrator, `${first.runId}:interrupt-request`)).toHaveProperty("unresponsiveAt")
    adapter.releaseInterrupt()
    await settle()
    expect(run(orchestrator, first.runId).status).toBe("interrupted")
    expect(item(orchestrator, `${first.runId}:interrupt-result`)?.type).toBe("run_interrupt_result")
  })

  it("treats an adapter run reaching a terminal status as the confirmation", async () => {
    const { adapter, orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.mute = true
    await orchestrator.interrupt()
    adapter.finish("failed")
    await settle()
    expect(run(orchestrator, first.runId).status).toBe("interrupted")
  })

  it("force stop closes the provider, expires requests and is idempotent", async () => {
    const { adapter, broker, orchestrator } = build()
    const first = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.mute = true
    adapter.openApproval("req-1")
    await orchestrator.interrupt()
    await settle()
    const [one, two] = await Promise.all([orchestrator.forceStop(), orchestrator.forceStop()])
    expect(one).toEqual({ ok: true, runId: first.runId })
    expect(two).toEqual({ ok: true, runId: first.runId })
    expect(adapter.calls.filter((call) => call === "close")).toHaveLength(1)
    expect(run(orchestrator, first.runId).status).toBe("interrupted")
    expect(broker.state("req-1")).toBe("expired")
    expect(await orchestrator.forceStop()).toMatchObject({ ok: false, code: "nothing_to_stop" })
  })

  it.each(["interrupt", "forceStop"] as const)(
    "%s while the provider starts ends the run and leaves the next one alone",
    async (stop) => {
      const { adapter, orchestrator } = build()
      let release: () => void = () => undefined
      adapter.startGate = new Promise((resolve) => {
        release = resolve
      })
      const first = accepted(await orchestrator.prompt({ text: "one" }))
      await settle()
      await orchestrator[stop]()
      await settle()
      expect(run(orchestrator, first.runId).status).toBe("interrupted")
      const second = accepted(await orchestrator.prompt({ text: "two" }))
      await settle()
      release()
      await settle()
      expect(adapter.calls).toEqual(["start:one", "close", "start:two"])
      expect(run(orchestrator, second.runId).status).toBe("running")
      adapter.finish()
      await settle()
      expect(run(orchestrator, second.runId).status).toBe("completed")
    },
  )

  it("interrupt while an open session takes the message ends the run before it is sent", async () => {
    const { adapter, orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.finish()
    await settle()
    let release: () => void = () => undefined
    adapter.startGate = new Promise((resolve) => {
      release = resolve
    })
    const second = accepted(await orchestrator.prompt({ text: "two" }))
    await settle()
    await orchestrator.interrupt()
    await settle()
    expect(run(orchestrator, second.runId).status).toBe("interrupted")
    release()
    const third = accepted(await orchestrator.prompt({ text: "three" }))
    await settle()
    expect(adapter.calls.slice(2)).toEqual(["close", "resume:native-1:three"])
    expect(run(orchestrator, third.runId).status).toBe("running")
  })

  it("interrupt while the previous session closes never sends the message", async () => {
    const { adapter, orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.finish()
    await settle()
    let release: () => void = () => undefined
    adapter.closeGate = new Promise((resolve) => {
      release = resolve
    })
    const selection = { ...SELECTION, model: "claude-sonnet-4-5" }
    const second = accepted(await orchestrator.prompt({ text: "two", selection }))
    await settle()
    await orchestrator.interrupt()
    release()
    await settle()
    expect(run(orchestrator, second.runId).status).toBe("interrupted")
    expect(adapter.calls).toEqual(["start:one", "close"])
  })

  it.each(["interrupt", "forceStop"] as const)(
    "%s on an idle session closes the approval its background work was waiting for",
    async (stop) => {
      const { adapter, orchestrator, store } = build()
      await orchestrator.prompt({ text: "one" })
      await settle()
      adapter.finish()
      await settle()
      adapter.backgroundWork = true
      adapter.openApproval("late")
      await settle()
      expect(item(orchestrator, "late")?.status).toBe("waiting")

      expect(await orchestrator[stop]()).toMatchObject({ ok: true })
      await settle()
      expect(item(orchestrator, "late")).toMatchObject({ status: "cancelled", live: false })
      expect(store.state.thread.pendingRequests).toEqual([])

      const next = accepted(await orchestrator.prompt({ text: "two" }))
      await settle()
      expect(run(orchestrator, next.runId).status).toBe("running")
      await orchestrator.close()
    },
  )

  it("says the background work was not stopped when the provider cannot confirm it", async () => {
    const { adapter, orchestrator } = build()
    const { runId } = accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.finish()
    await settle()
    adapter.backgroundWork = true
    adapter.close = async () => {
      throw new Error("still alive")
    }
    expect(await orchestrator.interrupt()).toMatchObject({ ok: false, code: "validation_error" })
    expect(item(orchestrator, `${runId}:stop-unconfirmed`)).toMatchObject({
      type: "system_notice",
      level: "warning",
    })
  })

  it("answers nothing_to_stop without a run", async () => {
    const { orchestrator } = build()
    expect(await orchestrator.interrupt()).toMatchObject({ ok: false, code: "nothing_to_stop" })
    expect(await orchestrator.forceStop()).toMatchObject({ ok: false, code: "nothing_to_stop" })
  })
})

describe("respond", () => {
  it("maps request errors to refusals", async () => {
    const { adapter, orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.openApproval("req-1")
    expect(await orchestrator.respond("req-1", { answers: {} } as never)).toMatchObject({
      ok: false,
      code: "invalid_response",
    })
    expect(await orchestrator.respond("req-1", { decision: "accept" })).toEqual({ ok: true })
    expect(await orchestrator.respond("req-1", { decision: "accept" })).toMatchObject({
      ok: false,
      code: "already_resolved",
    })
    expect(await orchestrator.respond("nope", { decision: "accept" })).toMatchObject({
      ok: false,
      code: "request_not_live",
    })
  })
})

describe("S5: restart", () => {
  it("interrupts the running run, holds the queue and releases it with a new prompt", async () => {
    const dir = dataDir()
    const before = build({ dir })
    const running = accepted(await before.orchestrator.prompt({ text: "one" }))
    const queued = accepted(await before.orchestrator.prompt({ text: "two" }))
    await settle()
    before.adapter.openApproval("req-old")
    await settle()

    expect(new StateStore({ selection: SELECTION, dir }).state.thread.pendingRequests).toEqual([
      "req-old",
    ])
    const after = build({ dir })
    expect(after.store.state.thread.pendingRequests).toEqual([])
    expect(run(after.orchestrator, running.runId).status).toBe("interrupted")
    expect(run(after.orchestrator, queued.runId)).toMatchObject({
      status: "queued",
      queuePosition: 1,
    })
    expect(after.orchestrator.snapshot().seq).toBeGreaterThan(before.orchestrator.snapshot().seq)
    await settle()
    expect(after.adapter.calls).toEqual([])

    const fresh = accepted(await after.orchestrator.prompt({ text: "three" }))
    await settle()
    expect(after.adapter.calls).toEqual(["resume:native-1:three"])
    after.adapter.finish()
    await settle()
    expect(run(after.orchestrator, fresh.runId).status).toBe("completed")
    expect(run(after.orchestrator, queued.runId).status).toBe("running")
    expect(after.adapter.calls.at(-1)).toBe("turn:two:claude-opus-5-5")
  })

  it("releases the held queue with resume", async () => {
    const dir = dataDir()
    const before = build({ dir })
    accepted(await before.orchestrator.prompt({ text: "one" }))
    const queued = accepted(await before.orchestrator.prompt({ text: "two" }))
    await settle()
    const after = build({ dir })
    expect(await after.orchestrator.resume()).toEqual({ ok: true })
    await settle()
    expect(run(after.orchestrator, queued.runId).status).toBe("running")
  })

  it("starts without resume when there is no data dir", async () => {
    const before = build()
    accepted(await before.orchestrator.prompt({ text: "one" }))
    await settle()
    const after = build()
    expect(after.orchestrator.snapshot().runs).toEqual([])
    accepted(await after.orchestrator.prompt({ text: "two" }))
    await settle()
    expect(after.adapter.calls).toEqual(["start:two"])
  })
})

describe("S6: preferences", () => {
  it("keeps idleCompaction off across a restart", () => {
    const dir = dataDir()
    const first = new StateStore({ selection: SELECTION, dir })
    expect(first.state.preferences.idleCompaction).toBe("ask")
    first.state.preferences.idleCompaction = "off"
    first.save()
    const second = new StateStore({ selection: SELECTION, dir })
    expect(second.state.preferences.idleCompaction).toBe("off")
  })

  it("ignores a corrupt state file", async () => {
    const dir = dataDir()
    const { writeFileSync } = await import("node:fs")
    writeFileSync(join(dir, "session-state.json"), "{nope")
    const store = new StateStore({ selection: SELECTION, dir })
    expect(store.state.preferences.idleCompaction).toBe("ask")
    expect(store.state.thread.queue).toEqual([])
  })
})

describe("event log", () => {
  it("re-sequences adapter events session-wide", async () => {
    const { adapter, orchestrator } = build()
    accepted(await orchestrator.prompt({ text: "one" }))
    await settle()
    adapter.finish()
    accepted(await orchestrator.prompt({ text: "two" }))
    await settle()
    const seqs: number[] = []
    orchestrator.follow(0, { snapshot: () => undefined, event: (event) => seqs.push(event.seq) })
    expect(seqs).toEqual(seqs.map((_, index) => index + 1))
    expect(seqs.length).toBeGreaterThan(8)
  })
})
