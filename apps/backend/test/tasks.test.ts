import { mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Task } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ClientsStore } from "../src/clients/clients-store.ts"
import { writeRecord } from "../src/database.ts"
import { startServer } from "../src/server.ts"
import { PERSON, TASKS_FILE, type TaskAuthor, TasksStore } from "../src/tasks/tasks-store.ts"
import { refuseWrites, removeData, setAsideIn } from "./lib/database.ts"

const NOW = Date.parse("2026-12-22T12:00:00Z")
const AT = "2026-12-22T12:00:00.000Z"

let dir: string
let sol: string
let luna: string
let agent: TaskAuthor

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-tasks-"))
  const clients = new ClientsStore({ dir })
  const add = (name: string) =>
    clients.save({ name, initials: "CL", color: "#22C55E", brandNotes: "" }).at(-1)?.id as string
  sol = add("Sol")
  luna = add("Luna")
  agent = { by: "agent", clientId: sol, threadId: "new-1", runId: "run-1" }
})

afterEach(() => {
  removeData(dir)
})

function open(): TasksStore {
  return new TasksStore({ dir, clients: new ClientsStore({ dir }), now: () => NOW })
}

function create(store: TasksStore, clientId: string | undefined = sol): Task {
  return store.apply(PERSON, {
    kind: "create",
    title: "Enviar reporte",
    notes: "",
    ...(clientId === undefined ? {} : { clientId }),
  })
}

function codeOf(action: () => unknown): unknown {
  try {
    action()
  } catch (error) {
    return (error as { code?: unknown }).code
  }
  return "accepted"
}

describe("TasksStore", () => {
  it("keeps the task and who did what, when and where after a restart", () => {
    const store = open()
    const { id: taskId } = create(store)
    store.apply(agent, { kind: "complete", taskId, revision: 1 })
    store.apply(PERSON, { kind: "reopen", taskId, revision: 2 })
    expect(open().list()).toEqual([
      {
        id: taskId,
        title: "Enviar reporte",
        notes: "",
        clientId: sol,
        revision: 3,
        threadId: "new-1",
        history: [
          { kind: "created", by: "person", at: AT },
          { kind: "completed", by: "agent", at: AT, threadId: "new-1", runId: "run-1" },
          { kind: "reopened", by: "person", at: AT },
        ],
      },
    ])
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([])
  })

  it("accepts a task without client and refuses an unknown one", () => {
    const store = open()
    const command = { kind: "create", title: "Una", notes: "" } as const
    expect(store.apply(PERSON, command)).not.toHaveProperty("clientId")
    expect(codeOf(() => store.apply(PERSON, { ...command, clientId: "nobody" }))).toBe(
      "unknown_client",
    )
    expect(store.list()).toHaveLength(1)
  })

  it("always gives the agent's task the client of its conversation", () => {
    const command = { kind: "create", title: "Una", notes: "", clientId: luna } as const
    expect(open().apply(agent, command)).toMatchObject({ clientId: sol, threadId: "new-1" })
  })

  it("hides from the agent the tasks of another client", () => {
    const store = open()
    const { id: taskId } = create(store, luna)
    expect(codeOf(() => store.apply(agent, { kind: "complete", taskId, revision: 1 }))).toBe(
      "unknown_task",
    )
  })

  it("lets only the person edit, reopen and link", () => {
    const store = open()
    const { id: taskId } = create(store)
    for (const command of [
      { kind: "edit", taskId, revision: 1, title: "Otra", notes: "" },
      { kind: "reopen", taskId, revision: 1 },
      { kind: "link", taskId, threadId: "new-2" },
    ] as const) {
      expect(codeOf(() => store.apply(agent, command))).toBe("not_allowed")
    }
  })

  it("plans a task and keeps one source of truth for done", () => {
    const store = open()
    const { id: taskId } = create(store)
    const plan = { kind: "plan", taskId } as const
    const doing = store.apply(PERSON, {
      ...plan,
      revision: 1,
      status: "doing",
      priority: "high",
      dueDate: "2026-12-24",
    })
    expect(doing).toMatchObject({ started: true, priority: "high", dueDate: "2026-12-24" })
    expect(open().list()).toEqual([doing])
    const done = store.apply(agent, { ...plan, revision: 2, status: "done" })
    expect(done).not.toHaveProperty("started")
    expect(done.history.at(-1)).toMatchObject({ kind: "completed", by: "agent" })
    expect(codeOf(() => store.apply(agent, { ...plan, revision: 3, status: "todo" }))).toBe(
      "not_allowed",
    )
    const back = store.apply(PERSON, { ...plan, revision: 3, status: "doing", dueDate: null })
    expect(back).toMatchObject({ started: true, priority: "high", revision: 4 })
    expect(back).not.toHaveProperty("dueDate")
    expect(back.history.at(-1)?.kind).toBe("reopened")
  })

  it("refuses an old revision and a repeated change", () => {
    const store = open()
    const { id: taskId } = create(store)
    expect(codeOf(() => store.apply(PERSON, { kind: "reopen", taskId, revision: 1 }))).toBe(
      "invalid_transition",
    )
    store.apply(PERSON, { kind: "complete", taskId, revision: 1 })
    expect(codeOf(() => store.apply(PERSON, { kind: "reopen", taskId, revision: 1 }))).toBe(
      "stale_revision",
    )
    expect(codeOf(() => store.apply(PERSON, { kind: "complete", taskId, revision: 2 }))).toBe(
      "invalid_transition",
    )
  })

  it("links a conversation without a new revision and drops it when the client changes", () => {
    const store = open()
    const { id: taskId } = create(store)
    const linked = store.apply(PERSON, { kind: "link", taskId, threadId: "new-2" })
    expect(linked).toMatchObject({ threadId: "new-2", revision: 1 })
    const edit = { kind: "edit", taskId, title: "Otra", notes: "" } as const
    const same = store.apply(PERSON, { ...edit, revision: 1, clientId: sol })
    expect(same).toMatchObject({ title: "Otra", threadId: "new-2", revision: 2 })
    const moved = store.apply(PERSON, { ...edit, revision: 2, clientId: luna })
    expect(moved).not.toHaveProperty("threadId")
    expect(moved.history).toEqual(same.history)
  })

  it.each([
    ["broken JSON", "{ nope"],
    ["another version", JSON.stringify({ version: 2, tasks: [] })],
    ["another shape", JSON.stringify({ version: 1, tasks: {} })],
  ])("sets a damaged record aside untouched: %s", (_name, body) => {
    writeRecord(dir, TASKS_FILE, body)
    const store = open()
    expect(store.list()).toEqual([])
    create(store)
    expect(setAsideIn(dir, TASKS_FILE)).toEqual([body])
    expect(open().list()).toHaveLength(1)
  })

  it("does not claim a change was saved when the disk refuses", () => {
    const store = open()
    store.list()
    refuseWrites(dir, true)
    expect(codeOf(() => create(store))).toBe("tasks_failed")
    expect(store.list()).toEqual([])
  })
})

describe("the tasks route", () => {
  const headers = { authorization: "Bearer launch", origin: "http://localhost:5173" }

  it("lists and changes as the person, and refuses with a code", async () => {
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      tasks: open(),
    })
    const url = `http://127.0.0.1:${server.port}/tasks`
    const post = (body: string) => fetch(url, { method: "POST", headers, body })
    try {
      expect((await fetch(url, { headers: { origin: headers.origin } })).status).toBe(401)
      const created = await post(JSON.stringify({ kind: "create", title: "Una", by: "agent" }))
      const { tasks } = (await created.json()) as { tasks: Task[] }
      expect(tasks).toMatchObject([{ title: "Una", history: [{ by: "person" }] }])
      const listed = await fetch(url, { headers })
      expect(await listed.json()).toEqual({ tasks })
      const taskId = tasks[0]?.id
      const stale = await post(JSON.stringify({ kind: "complete", taskId, revision: 9 }))
      expect(stale.status).toBe(409)
      expect(await stale.json()).toMatchObject({ error: "stale_revision" })
      expect((await post("{ nope")).status).toBe(400)
      expect((await post(JSON.stringify({ kind: "delete" }))).status).toBe(400)
    } finally {
      await server.close()
    }
  })
})
