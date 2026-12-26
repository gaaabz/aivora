import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Client, Routine, RoutineCommand } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { writeRecord } from "../src/database.ts"
import {
  answerRoutineChange,
  LATE_MS,
  ROUTINES_FILE,
  type RoutineRunner,
  Routines,
} from "../src/routines/routines.ts"
import type { Result } from "../src/session/orchestrator.ts"
import { removeData, setAsideIn } from "./lib/database.ts"

const at = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 5, day, hour, minute).getTime()

const CREATE: RoutineCommand = {
  kind: "create",
  clientId: "acme",
  prompt: "Prepara ideas",
  days: [0, 1, 2, 3, 4, 5, 6],
  time: "09:00",
  selection: { provider: "claude", model: "some-model", options: [] },
  runtimeMode: "approval-required",
}

let dir: string
let now: number
let started: string[]
let working: Set<string>
let answer: Result

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-routines-"))
  now = at(1, 8)
  started = []
  working = new Set()
  answer = { ok: true }
})

afterEach(() => {
  removeData(dir)
})

function open(): Routines {
  const runner: RoutineRunner = {
    start: async (_routine, threadId) => {
      started.push(threadId)
      return answer
    },
    running: (threadId) => working.has(threadId),
    taken: () => false,
  }
  return new Routines({
    dir,
    clients: { list: () => [{ id: "acme" } as Client] },
    runner,
    now: () => now,
  })
}

function only(routines: Routines): Routine {
  const [routine] = routines.list()
  if (routine === undefined) throw new Error("there is no routine")
  return routine
}

async function enabled(): Promise<Routines> {
  const routines = open()
  await routines.apply(CREATE)
  await routines.apply({ kind: "enable", id: only(routines).id, enabled: true })
  return routines
}

describe("routines", () => {
  it("are created paused and do nothing until the person enables them", async () => {
    const routines = open()
    await routines.apply(CREATE)
    now = at(1, 9)
    await routines.tick()
    expect(only(routines).enabled).toBe(false)
    expect(started).toEqual([])
  })

  it("run once at their time, also after closing and opening", async () => {
    const routines = await enabled()
    now = at(1, 9)
    await routines.tick()
    await routines.tick()
    const again = open()
    await again.tick()
    expect(started).toHaveLength(1)
    expect(only(again)).toMatchObject({ threadId: started[0], last: { result: "started" } })
  })

  it("show a missed time instead of running it late", async () => {
    await enabled()
    now = at(4, 12)
    const routines = open()
    await routines.tick()
    expect(started).toEqual([])
    expect(only(routines).last).toEqual({ at: at(4, 9), result: "missed" })
  })

  it("still run within the margin after their time", async () => {
    const routines = await enabled()
    now = at(1, 9) + LATE_MS
    await routines.tick()
    expect(started).toHaveLength(1)
  })

  it("never run twice at once", async () => {
    const routines = await enabled()
    now = at(1, 9)
    await routines.tick()
    working.add(started[0] ?? "")
    now = at(2, 9)
    await routines.tick()
    expect(only(routines).last).toEqual({ at: at(2, 9), result: "busy" })
    await expect(routines.apply({ kind: "try", id: only(routines).id })).rejects.toThrow(
      "ya está trabajando",
    )
    expect(started).toHaveLength(1)
  })

  it("do not run a time that passed before they were enabled", async () => {
    now = at(1, 9, 1)
    const routines = await enabled()
    await routines.tick()
    expect(started).toEqual([])
    expect(only(routines).last).toBeUndefined()
  })

  it("can be tried while paused and keep the reason of a failure", async () => {
    answer = { ok: false, code: "no_session_running", message: "sin proveedor" }
    const routines = open()
    await routines.apply(CREATE)
    await routines.apply({ kind: "try", id: only(routines).id })
    expect(only(routines).last).toMatchObject({ result: "failed", message: "sin proveedor" })
  })

  it("refuse an unknown client and a malformed request", async () => {
    const routines = open()
    const unknown = await answerRoutineChange(
      routines,
      JSON.stringify({ ...CREATE, clientId: "other" }),
    )
    expect(unknown.status).toBe(404)
    expect((await answerRoutineChange(routines, "{")).status).toBe(400)
    expect(routines.list()).toEqual([])
  })

  it("set a damaged record aside", () => {
    const body = '{"version":1,"routines":[{"id":"a"}]}'
    writeRecord(dir, ROUTINES_FILE, body)
    expect(open().list()).toEqual([])
    expect(setAsideIn(dir, ROUTINES_FILE)).toEqual([body])
  })
})
