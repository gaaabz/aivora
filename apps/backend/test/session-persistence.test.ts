import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { readHistory } from "../src/database.ts"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { SAVE_FAILED_MESSAGE, SessionOrchestrator } from "../src/session/orchestrator.ts"
import { HISTORY_FILE, STATE_FILE, StateStore } from "../src/session/state-store.ts"
import { refuseWrites, removeData } from "./lib/database.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"

const dirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) removeData(dir)
})

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aivora-persistence-"))
  dirs.push(dir)
  return dir
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

function build(dir: string) {
  const broker = new RequestBroker()
  const adapter = new FakeAdapter(broker)
  const store = new StateStore({ selection: SELECTION, dir })
  const orchestrator = new SessionOrchestrator({
    adapters: { claude: adapter },
    broker,
    store,
    cwd: process.cwd(),
  })
  return { adapter, store, orchestrator }
}

function texts(orchestrator: SessionOrchestrator): string[] {
  return orchestrator
    .snapshot()
    .items.flatMap((item) =>
      item.type === "user_message" || item.type === "assistant_message" ? [item.text] : [],
    )
}

function quiet() {
  return vi.spyOn(process.stderr, "write").mockImplementation(() => true)
}

describe("the visible conversation", () => {
  it("is there after a restart, and the next turn adds to it", async () => {
    const dir = dataDir()
    const first = build(dir)
    await first.orchestrator.prompt({ text: "one" })
    await settle()
    first.adapter.finish()
    await settle()
    await first.orchestrator.close()

    const second = build(dir)
    expect(texts(second.orchestrator)).toEqual(["one", "hello"])
    const snapshots: number[] = []
    second.orchestrator.follow(undefined, {
      snapshot: (snapshot) => snapshots.push(snapshot.items.length),
      event: () => undefined,
    })
    expect(snapshots).toEqual([2])
    await second.orchestrator.prompt({ text: "two" })
    await settle()
    expect(second.adapter.calls).toEqual(["resume:native-1:two"])
    expect(texts(second.orchestrator)).toEqual(["one", "hello", "two", "hello"])
  })

  it("closes what a killed backend left open and keeps the queue", async () => {
    const dir = dataDir()
    const first = build(dir)
    await first.orchestrator.prompt({ text: "one" })
    await settle()
    first.adapter.openApproval("req-1")
    await settle()
    await first.orchestrator.prompt({ text: "two" })
    first.store.saveHistory(first.orchestrator.snapshot())

    const { orchestrator } = build(dir)
    const { runs, items } = orchestrator.snapshot()
    expect(runs.map((run) => run.status)).toEqual(["interrupted", "queued"])
    expect(items.map((item) => [item.type, item.status])).toEqual([
      ["user_message", "completed"],
      ["assistant_message", "cancelled"],
      ["approval_request", "cancelled"],
      ["user_message", "pending"],
    ])
    expect(items[2]).toMatchObject({ live: false })
  })

  it("loads a state file from before the history existed", () => {
    const dir = dataDir()
    const queue = [{ runId: "run-2", text: "next" }]
    const runHistory = [
      {
        runId: "run-1",
        ordinal: 1,
        providerId: "claude",
        started: true,
        status: "completed",
        messages: [
          {
            itemId: "u1",
            runId: "run-1",
            role: "user",
            kind: "user_message",
            text: "old",
            status: "completed",
          },
          {
            itemId: "a1",
            runId: "run-1",
            role: "assistant",
            kind: "assistant_message",
            text: "answer",
            status: "completed",
          },
        ],
      },
    ]
    writeFileSync(
      join(dir, STATE_FILE),
      JSON.stringify({
        thread: {
          provider: "claude",
          selection: SELECTION,
          resumeId: "native-9",
          cursor: 12,
          queue,
          runHistory,
        },
        preferences: { idleCompaction: "off" },
      }),
    )
    const { orchestrator, store } = build(dir)
    expect(store.state.thread).toMatchObject({ resumeId: "native-9", queue, queueHeld: true })
    expect(store.state.thread.runHistory?.[0]).toEqual(runHistory[0])
    expect(store.state.preferences.idleCompaction).toBe("off")
    expect(texts(orchestrator)).toEqual(["old", "answer", "next"])
  })

  it("dates a chat without a stored date by its last run and leaves the files alone", () => {
    const dir = dataDir()
    const thread = { provider: "claude", selection: SELECTION, title: "Hola", cursor: 4 }
    const at = "2026-01-02T10:00:00.000Z"
    const run = { id: "run-1", status: "completed", updatedAt: at }
    const state = JSON.stringify({ thread, preferences: { idleCompaction: "ask" } })
    const history = JSON.stringify({ runs: [run], items: [] })
    writeFileSync(join(dir, STATE_FILE), state)
    writeFileSync(join(dir, HISTORY_FILE), history)
    const summary = build(dir).orchestrator.summary()
    expect(summary).toMatchObject({ providerId: "claude", updatedAt: at })
    expect(summary).not.toHaveProperty("usedProviderIds")
    expect(readFileSync(join(dir, STATE_FILE), "utf8")).toBe(state)
    expect(readFileSync(join(dir, HISTORY_FILE), "utf8")).toBe(history)
  })

  it("does not date a chat with the placeholder of a history without dates", () => {
    const dir = dataDir()
    const runHistory = [
      {
        runId: "run-1",
        ordinal: 1,
        providerId: "claude",
        started: true,
        status: "completed",
        messages: [],
      },
    ]
    const thread = {
      provider: "claude",
      selection: SELECTION,
      title: "Hola",
      cursor: 4,
      runHistory,
    }
    writeFileSync(join(dir, STATE_FILE), JSON.stringify({ thread }))
    expect(build(dir).orchestrator.summary()).toMatchObject({
      updatedAt: null,
      usedProviderIds: ["claude"],
    })
  })

  it("keeps a long conversation whole and writes only what changed", () => {
    const dir = dataDir()
    const store = new StateStore({ selection: SELECTION, dir })
    const at = new Date().toISOString()
    const ids = ["a", "b", "c"]
    const runs = ids.map((id) => ({ id, status: "completed", updatedAt: at }) as const)
    const items = ids.map(
      (id, index) =>
        ({
          id: `${id}-user`,
          runId: id,
          ordinal: index + 1,
          status: "completed",
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          type: "user_message",
          text: "x".repeat(5 * 1024 * 1024),
          inputIntent: "turn_start",
        }) as const,
    )
    expect(store.saveHistory({ runs, items })).toBe(true)
    const stringify = vi.spyOn(JSON, "stringify")
    const [first, ...others] = items
    const edited = { ...(first as (typeof items)[number]), text: "short" }
    expect(store.saveHistory({ runs, items: [edited, ...others] })).toBe(true)
    expect(stringify.mock.calls.map(([value]) => value)).toEqual([edited])
    stringify.mockRestore()
    const { history } = new StateStore({ selection: SELECTION, dir })
    expect(history.runs.map(({ id }) => id)).toEqual(ids)
    expect(history.items.map((item) => ("text" in item ? item.text.length : 0))).toEqual([
      5,
      5 * 1024 * 1024,
      5 * 1024 * 1024,
    ])
  })
})

describe("data that cannot be used", () => {
  it.each([STATE_FILE, HISTORY_FILE])(
    "leaves a damaged %s as it is and starts without it",
    async (file) => {
      const log = quiet()
      const dir = dataDir()
      writeFileSync(join(dir, file), '{"thread":{"resumeId":"nat')
      const { orchestrator, adapter } = build(dir)
      await orchestrator.prompt({ text: "one" })
      await settle()
      adapter.finish()
      await settle()
      expect(readFileSync(join(dir, file), "utf8")).toBe('{"thread":{"resumeId":"nat')
      expect(log.mock.calls.join()).toContain("not imported")
      expect(texts(build(dir).orchestrator)).toEqual(["one", "hello"])
    },
  )

  it("fails the turn visibly when the state cannot be saved, and recovers", async () => {
    quiet()
    const dir = dataDir()
    const { orchestrator, adapter } = build(dir)
    refuseWrites(dir, true)
    const refused = await orchestrator.prompt({ text: "one" })
    await settle()
    expect(orchestrator.snapshot().runs).toMatchObject([
      { status: "failed", failure: { message: SAVE_FAILED_MESSAGE } },
    ])
    expect(refused).toMatchObject({ ok: true })
    expect(adapter.calls).toEqual([])
    refuseWrites(dir, false)
    await orchestrator.prompt({ text: "two" })
    await settle()
    expect(adapter.calls).toEqual(["start:two"])
  })

  it("ends a running turn even when saving fails half way, and saves it later", async () => {
    quiet()
    const dir = dataDir()
    const { orchestrator, adapter } = build(dir)
    await orchestrator.prompt({ text: "one" })
    await settle()
    refuseWrites(dir, true)
    adapter.openApproval("req-1")
    await settle()
    await orchestrator.respond("req-1", { decision: "accept" })
    adapter.finish()
    await settle()
    expect(orchestrator.snapshot().runs).toMatchObject([{ status: "completed" }])
    refuseWrites(dir, false)
    await orchestrator.close()
    expect(readHistory(dir, "main")?.runs).toMatchObject([{ status: "completed" }])
  })
})
