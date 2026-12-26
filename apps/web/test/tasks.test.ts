import type {
  SessionThreadSummary,
  Task,
  TaskCommand,
  TasksBridge,
  TasksOutcome,
  TurnItem,
} from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { ProviderRow } from "../src/chat/model/rows"
import { draftClient } from "../src/chat/new-chat-context"
import { rowOfRun } from "../src/chat/task-point"
import { ProviderTimeline } from "../src/chat/timeline/provider-timeline"
import { NO_CLIENT } from "../src/clients/client-choice"
import { TaskBoard } from "../src/tasks/task-board"
import { TaskDetail } from "../src/tasks/task-detail"
import { saveTask } from "../src/tasks/task-dialog"
import { TaskList } from "../src/tasks/task-list"
import {
  byDueDate,
  conversationOf,
  dueLabel,
  groupOf,
  matchesSearch,
  passesFilter,
  readTasksLayout,
  requestDraft,
  saveTasksLayout,
  taskPrompt,
  tasksSummary,
} from "../src/tasks/tasks-model"
import {
  createTasksStore,
  NO_TASKS_BRIDGE_MESSAGE,
  readTasksBridge,
  STALE_TASK_MESSAGE,
} from "../src/tasks/tasks-store"
import { CLIENTS } from "./clients-fixture"

const AT = "2026-12-22T10:00:00.000Z"
const TODAY = "2026-12-22"
const THREAD: SessionThreadSummary = {
  id: "new-1",
  title: "Reporte de diciembre",
  status: "completed",
  providerId: "claude",
  instanceId: "claude",
  updatedAt: AT,
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Enviar reporte",
    notes: "",
    clientId: "ca",
    revision: 1,
    history: [{ kind: "created", by: "person", at: AT }],
    ...overrides,
  }
}

const DONE = task({
  id: "t2",
  revision: 2,
  threadId: "new-1",
  history: [
    { kind: "created", by: "person", at: AT },
    { kind: "completed", by: "agent", at: AT, threadId: "new-1", runId: "r1" },
  ],
})

function refused(code: "stale_revision" | "tasks_failed"): TasksOutcome {
  return { ok: false, refusal: { code, message: "No se pudo." } }
}

describe("tasks store", () => {
  it("recognizes only a complete bridge", () => {
    const listTasks = async (): Promise<TasksOutcome> => ({ ok: true, tasks: [] })
    const bridge: TasksBridge = { listTasks, changeTask: listTasks }
    expect(readTasksBridge(bridge)).toBe(bridge)
    expect(readTasksBridge({ listTasks })).toBeUndefined()
  })

  it("says why there are no tasks without a bridge", async () => {
    const store = createTasksStore(undefined)
    await store.load()
    expect(store.getSnapshot()).toMatchObject({ status: "error", error: NO_TASKS_BRIDGE_MESSAGE })
  })

  it("shows the current task after a change made on an old one", async () => {
    const store = createTasksStore({
      listTasks: async () => ({ ok: true, tasks: [DONE] }),
      changeTask: async () => refused("stale_revision"),
    })
    const outcome = await store.change({ kind: "complete", taskId: "t2", revision: 1 })
    expect(outcome).toMatchObject({ refusal: { message: STALE_TASK_MESSAGE } })
    expect(store.getSnapshot()).toEqual({ status: "ready", tasks: [DONE] })
  })

  it("keeps the known tasks when a reload fails", async () => {
    const store = createTasksStore(
      { listTasks: async () => refused("tasks_failed"), changeTask: vi.fn() },
      { status: "ready", tasks: [DONE] },
    )
    await store.load()
    expect(store.getSnapshot()).toEqual({ status: "error", tasks: [DONE], error: "No se pudo." })
  })
})

describe("saving a task", () => {
  it("creates or edits, and never sends an empty title", async () => {
    const change = vi.fn(
      async (_command: TaskCommand): Promise<TasksOutcome> => ({ ok: true, tasks: [] }),
    )
    await saveTask(change, { title: " Una ", notes: "" })
    await saveTask(change, { title: "Dos", notes: "", clientId: "ca" }, task())
    expect(change.mock.calls).toEqual([
      [{ kind: "create", title: "Una", notes: "" }],
      [{ kind: "edit", taskId: "t1", revision: 1, title: "Dos", notes: "", clientId: "ca" }],
    ])
    expect(await saveTask(change, { title: " ", notes: "" })).toMatchObject({ ok: false })
    expect(change).toHaveBeenCalledTimes(2)
  })
})

describe("task detail", () => {
  function render(shown: Task, threads: readonly SessionThreadSummary[] | undefined): string {
    const noop = (): void => undefined
    return renderToStaticMarkup(
      createElement(TaskDetail, {
        task: shown,
        client: CLIENTS.find((client) => client.id === shown.clientId),
        threads,
        today: TODAY,
        historyOpen: true,
        onMove: noop,
        onClose: noop,
        onEdit: noop,
        onStart: noop,
        onOpen: noop,
      }),
    )
  }

  it("offers to start a conversation only while the task is open and has none", () => {
    expect(render(task(), [THREAD])).toContain("Empezar conversación")
    expect(render({ ...DONE, threadId: undefined } as Task, [THREAD])).not.toContain(
      "Empezar conversación",
    )
    expect(render(DONE, [THREAD])).toContain("Ir a la conversación")
  })

  it("tells who, when and where, with a link to the conversation", () => {
    const html = render(DONE, [THREAD])
    expect(html).toContain("Creada por ti")
    expect(html).toContain("desde Tareas")
    expect(html).toContain("Completada por el agente")
    expect(html).toMatch(new RegExp(`datetime="${AT}"`, "i"))
    expect(html).toContain("en «Reporte de diciembre»")
    expect(html).toContain("Creada a mano")
    expect(html).toContain("Reabrir tarea")
  })

  it("does not link to a conversation that is gone", () => {
    expect(render(DONE, [])).toContain("en una conversación que ya no existe")
    expect(conversationOf("new-1", undefined)).toMatchObject({ kind: "open", threadId: "new-1" })
  })
})

describe("the board and the list", () => {
  const late = task({ id: "late", dueDate: "2026-12-21" })
  const now = task({ id: "now", dueDate: TODAY, priority: "high", started: true })
  const next = task({ id: "next", dueDate: "2026-12-23" })
  const free = task({ id: "free" })
  const all = [free, next, DONE, now, late]
  const noop = (): void => undefined
  const shared = {
    tasks: all,
    clients: CLIENTS,
    today: TODAY,
    selectedId: undefined,
    onSelect: noop,
  }

  it("groups by the day of the person, and a done task is never late", () => {
    expect([late, now, next, free].map((one) => groupOf(one, TODAY))).toEqual([
      "late",
      "today",
      "next",
      "next",
    ])
    expect(groupOf({ ...DONE, dueDate: "2026-01-01" }, TODAY)).toBe("done")
    expect(all.filter((one) => passesFilter(one, "open", TODAY))).toHaveLength(4)
    expect(tasksSummary(all, TODAY)).toBe("4 abiertas · 1 atrasada · 1 para hoy")
  })

  it("names the near days, also across a year", () => {
    expect([late, now, next, free].map((one) => dueLabel(one, TODAY))).toEqual([
      "Ayer",
      "Hoy",
      "Mañana",
      "Sin fecha",
    ])
    expect(dueLabel(task({ dueDate: "2027-01-01" }), "2026-12-31")).toBe("Mañana")
  })

  it("sorts by date and leaves the tasks without date at the end", () => {
    expect([free, next, now, late].sort(byDueDate).map(({ id }) => id)).toEqual([
      "late",
      "now",
      "next",
      "free",
    ])
  })

  it("searches in the title and the client without accents", () => {
    const client = CLIENTS.find(({ id }) => id === "ca")
    expect(matchesSearch(task(), client, "cafe")).toBe(true)
    expect(matchesSearch(task(), client, "REPORTE")).toBe(true)
    expect(matchesSearch(task(), client, "factura")).toBe(false)
  })

  it("draws three columns with a move button per card", () => {
    const html = renderToStaticMarkup(createElement(TaskBoard, { ...shared, onMove: noop }))
    for (const label of ["Por hacer", "En curso", "Hecha"]) expect(html).toContain(label)
    expect(html).toContain('aria-label="Pasar a Hecha: Enviar reporte"')
    expect(html.match(/draggable="true"/g)).toHaveLength(5)
  })

  it("lists the open groups first, without the done tasks", () => {
    const html = renderToStaticMarkup(createElement(TaskList, { ...shared, onToggle: noop }))
    expect(html).toMatch(/id="tasks-late".*id="tasks-today".*id="tasks-next"/s)
    expect(html).not.toContain('id="tasks-done"')
  })

  it("remembers the layout", () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    } as unknown as Storage
    expect(readTasksLayout(storage)).toBe("list")
    saveTasksLayout(storage, "board")
    expect(readTasksLayout(storage)).toBe("board")
  })
})

describe("starting a conversation from a task", () => {
  it("drafts the title and the notes", () => {
    expect(taskPrompt(task())).toBe("Ayúdame a resolver esta tarea: Enviar reporte")
    expect(taskPrompt(task({ notes: "Antes del lunes" }))).toContain("\n\nAntes del lunes")
  })

  it("keeps what was already written when a task is asked for", () => {
    expect(requestDraft("", " Recuérdame el reporte ")).toBe("Recuérdame el reporte")
    expect(requestDraft("Hola\n", "Recuérdame")).toBe("Hola\n\nRecuérdame")
  })

  it("uses the client of the task, or none when the task has none", () => {
    expect(draftClient(task(), CLIENTS, "gd")?.id).toBe("ca")
    expect(draftClient({ id: "t", title: "Suelta" }, CLIENTS, "gd")).toBeNull()
    expect(draftClient(undefined, CLIENTS, "mp")?.id).toBe("mp")
    expect(draftClient(undefined, CLIENTS, NO_CLIENT)).toBeNull()
  })
})

describe("the point of the history in the chat", () => {
  const items = [
    { id: "u0", runId: "r0" },
    { id: "u1", runId: "r1" },
  ] as unknown as readonly TurnItem[]
  const rows: readonly ProviderRow[] = ["u0", "u1"].map((id) => ({
    kind: "provider-user",
    id,
    text: `Mensaje ${id}`,
    steered: false,
    status: "completed",
  }))

  it("finds the first row of the turn, and nothing when it is gone", () => {
    expect(rowOfRun(rows, items, "r1")).toBe("u1")
    expect(rowOfRun(rows, items, "gone")).toBeUndefined()
    expect(rowOfRun(rows, items, null)).toBeUndefined()
  })

  it("draws the marker just before that row, and the whole chat without it", () => {
    const draw = (markedRowId: string | undefined): string =>
      renderToStaticMarkup(createElement(ProviderTimeline, { rows, markedRowId, marker: "AQUÍ" }))
    expect(draw("u1")).toMatch(/Mensaje u0.*AQUÍ.*Mensaje u1/s)
    expect(draw(undefined)).not.toContain("AQUÍ")
    expect(draw(undefined)).toContain("Mensaje u1")
  })
})
