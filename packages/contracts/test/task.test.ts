import { describe, expect, it } from "vitest"

import {
  isTaskDone,
  parseTaskCommand,
  parseTasks,
  TASK_LIMITS,
  taskPriority,
  taskStatus,
} from "../src/index.ts"

const AT = "2026-12-22T10:00:00.000Z"
const CREATED = { kind: "created", by: "person", at: AT }
const COMPLETED = {
  kind: "completed",
  by: "agent",
  at: AT,
  threadId: "new-1",
  runId: "run-1",
}
const TASK = {
  id: "t1",
  title: "Enviar reporte",
  notes: "",
  clientId: "sol",
  revision: 2,
  threadId: "new-1",
  history: [CREATED, COMPLETED],
}

describe("task commands", () => {
  it("cleans the title and drops what it does not know", () => {
    expect(
      parseTaskCommand({ kind: "create", title: " Enviar\n reporte ", by: "agent", threadId: "x" }),
    ).toEqual({ ok: true, value: { kind: "create", title: "Enviar reporte", notes: "" } })
  })

  it.each([
    ["title", { kind: "create", title: " " }],
    ["title", { kind: "create", title: "a".repeat(TASK_LIMITS.titleLength + 1) }],
    ["notes", { kind: "create", title: "a", notes: 3 }],
    ["clientId", { kind: "create", title: "a", clientId: "../x" }],
    ["dueDate", { kind: "create", title: "a", dueDate: "2026-02-30" }],
    ["dueDate", { kind: "create", title: "a", dueDate: "2026-12-22T10:00:00Z" }],
    ["priority", { kind: "create", title: "a", priority: "urgent" }],
    ["status", { kind: "plan", taskId: "t1", revision: 1, status: "open" }],
    ["taskId", { kind: "complete", revision: 1 }],
    ["revision", { kind: "reopen", taskId: "t1", revision: 0 }],
    ["threadId", { kind: "link", taskId: "t1", threadId: "../x" }],
  ])("names the wrong field %s", (field, input) => {
    expect(parseTaskCommand(input)).toMatchObject({ ok: false, field })
  })

  it("plans only what is sent, and null removes the date", () => {
    const plan = { kind: "plan", taskId: "t1", revision: 1 }
    expect(parseTaskCommand({ ...plan, dueDate: null })).toEqual({
      ok: true,
      value: { ...plan, dueDate: null },
    })
    expect(parseTaskCommand(plan).ok).toBe(false)
  })

  it("refuses an unknown change", () => {
    expect(parseTaskCommand({ kind: "delete", taskId: "t1", revision: 1 }).ok).toBe(false)
    expect(parseTaskCommand(null).ok).toBe(false)
  })
})

describe("stored tasks", () => {
  it("reads a task with its history", () => {
    expect(parseTasks([TASK])).toEqual({ ok: true, value: [TASK] })
  })

  it("reads an old task as medium priority, without date and with the state of its history", () => {
    const old = parsed([CREATED])
    expect(old).not.toHaveProperty("dueDate")
    expect(taskPriority(old)).toBe("medium")
    expect(taskStatus(old)).toBe("todo")
    expect(taskStatus(parsed([CREATED, COMPLETED]))).toBe("done")
  })

  it("keeps a task whose new fields are damaged", () => {
    const damaged = { ...TASK, dueDate: "mañana", priority: 7, started: true }
    expect(parseTasks([damaged])).toEqual({ ok: true, value: [TASK] })
  })

  it("knows from the last event whether a task is done", () => {
    const reopened = { kind: "reopened", by: "person", at: AT } as const
    expect(isTaskDone({ history: [] })).toBe(false)
    expect(isTaskDone(parsed([CREATED, COMPLETED]))).toBe(true)
    expect(isTaskDone(parsed([CREATED, COMPLETED, reopened]))).toBe(false)
  })

  it.each([
    ["an empty history", { ...TASK, history: [] }],
    ["no creation", { ...TASK, history: [COMPLETED] }],
    ["two completions in a row", { ...TASK, history: [CREATED, COMPLETED, COMPLETED] }],
    ["an unknown author", { ...TASK, history: [{ ...CREATED, by: "publisher" }] }],
    ["a broken moment", { ...TASK, history: [{ ...CREATED, at: "ayer" }] }],
    ["a foreign path", { ...TASK, threadId: "../x" }],
  ])("refuses %s", (_name, task) => {
    expect(parseTasks([task]).ok).toBe(false)
  })

  it("refuses two tasks with one id", () => {
    expect(parseTasks([TASK, TASK]).ok).toBe(false)
  })
})

function parsed(history: readonly unknown[]) {
  const result = parseTasks([{ ...TASK, history }])
  if (!result.ok || result.value[0] === undefined) throw new Error("unreadable task")
  return result.value[0]
}
