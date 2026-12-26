import { randomUUID } from "node:crypto"
import {
  isTaskDone,
  parseTasks,
  type Task,
  type TaskCommand,
  type TaskEvent,
  type TaskEventKind,
  type TaskStatus,
  type TasksRefusalCode,
  taskStatus,
} from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"

export const TASKS_FILE = "tasks.json"

export type TaskAuthor =
  | { readonly by: "person" }
  | {
      readonly by: "agent"
      readonly clientId: string
      readonly threadId: string
      readonly runId?: string | undefined
    }

export const PERSON: TaskAuthor = { by: "person" }

const AGENT_COMMANDS: ReadonlySet<TaskCommand["kind"]> = new Set(["create", "plan", "complete"])

export class TasksStoreError extends Error {
  readonly code: TasksRefusalCode

  constructor(code: TasksRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface TasksStoreOptions {
  readonly dir?: string
  readonly clients: Pick<ClientsStore, "list">
  readonly now?: () => number
}

export class TasksStore {
  readonly #dir: string | undefined
  readonly #clients: Pick<ClientsStore, "list">
  readonly #now: () => number
  #tasks: readonly Task[] | undefined

  constructor(options: TasksStoreOptions) {
    this.#dir = options.dir
    this.#clients = options.clients
    this.#now = options.now ?? Date.now
  }

  list(): readonly Task[] {
    this.#tasks ??= this.#load()
    return this.#tasks
  }

  apply(author: TaskAuthor, command: TaskCommand): Task {
    if (author.by === "agent" && !AGENT_COMMANDS.has(command.kind)) {
      throw new TasksStoreError("not_allowed", "Solo la persona puede hacer este cambio.")
    }
    const tasks = this.list()
    if (command.kind === "create") {
      const { title, notes, dueDate, priority, status = "todo" } = command
      const clientId = author.by === "agent" ? author.clientId : command.clientId
      this.#checkClient(clientId)
      const task: Task = {
        id: randomUUID(),
        title,
        notes,
        ...(clientId === undefined ? {} : { clientId }),
        ...(dueDate === undefined ? {} : { dueDate }),
        ...(priority === undefined ? {} : { priority }),
        revision: 1,
        ...(author.by === "agent" ? { threadId: author.threadId } : {}),
        history: [this.#event("created", author)],
      }
      const created = this.#withStatus(task, author, status)
      this.#save([...tasks, created])
      return created
    }
    const task = tasks.find((candidate) => candidate.id === command.taskId)
    if (task === undefined || (author.by === "agent" && task.clientId !== author.clientId)) {
      throw new TasksStoreError("unknown_task", "Esta tarea no existe.")
    }
    if (command.kind !== "link" && command.revision !== task.revision) {
      throw new TasksStoreError(
        "stale_revision",
        "La tarea cambió después de leerla. Vuelve a cargarla antes de cambiarla.",
      )
    }
    const changed = this.#next(task, author, command)
    this.#save(tasks.map((candidate) => (candidate === task ? changed : candidate)))
    return changed
  }

  #next(task: Task, author: TaskAuthor, command: Exclude<TaskCommand, { kind: "create" }>): Task {
    const revision = task.revision + 1
    switch (command.kind) {
      case "link":
        return { ...task, threadId: command.threadId }
      case "edit": {
        const { title, notes, clientId, dueDate, priority, status } = command
        const { id, threadId, started, history } = task
        const sameClient = clientId === task.clientId
        if (!sameClient) this.#checkClient(clientId)
        const edited: Task = {
          id,
          title,
          notes,
          ...(clientId === undefined ? {} : { clientId }),
          ...(dueDate === undefined ? {} : { dueDate }),
          ...(priority === undefined ? {} : { priority }),
          revision,
          ...(threadId === undefined || !sameClient ? {} : { threadId }),
          ...(started === undefined ? {} : { started }),
          history,
        }
        return status === undefined ? edited : this.#withStatus(edited, author, status)
      }
      case "plan": {
        const { priority = task.priority, status = taskStatus(task) } = command
        if (author.by === "agent" && isTaskDone(task) && status !== "done") {
          throw new TasksStoreError("not_allowed", "Solo la persona puede reabrir una tarea.")
        }
        const { dueDate: previous, ...rest } = task
        const dueDate = command.dueDate === undefined ? previous : command.dueDate
        const planned: Task = {
          ...rest,
          ...(dueDate === undefined || dueDate === null ? {} : { dueDate }),
          ...(priority === undefined ? {} : { priority }),
          revision,
        }
        return this.#withStatus(planned, author, status)
      }
      case "complete":
        if (isTaskDone(task)) {
          throw new TasksStoreError("invalid_transition", "La tarea ya está completada.")
        }
        return this.#withStatus({ ...task, revision }, author, "done")
      case "reopen":
        if (!isTaskDone(task)) {
          throw new TasksStoreError("invalid_transition", "La tarea ya está pendiente.")
        }
        return this.#withStatus({ ...task, revision }, author, "todo")
    }
  }

  #withStatus(task: Task, author: TaskAuthor, status: TaskStatus): Task {
    const { started: _started, ...rest } = task
    const done = isTaskDone(task)
    if (status === "done") {
      if (done) return rest
      return {
        ...rest,
        ...(author.by === "agent" ? { threadId: author.threadId } : {}),
        history: [...task.history, this.#event("completed", author)],
      }
    }
    return {
      ...rest,
      ...(status === "doing" ? { started: true } : {}),
      history: done ? [...task.history, this.#event("reopened", author)] : task.history,
    }
  }

  #event(kind: TaskEventKind, author: TaskAuthor): TaskEvent {
    const at = new Date(this.#now()).toISOString()
    if (author.by === "person") return { kind, by: author.by, at }
    const { by, threadId, runId } = author
    return { kind, by, at, threadId, ...(runId === undefined ? {} : { runId }) }
  }

  #checkClient(clientId: string | undefined): void {
    if (clientId === undefined) return
    if (!this.#clients.list().some((client) => client.id === clientId)) {
      throw new TasksStoreError("unknown_client", "Este cliente no existe.")
    }
  }

  #save(next: readonly Task[]): void {
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, TASKS_FILE, JSON.stringify({ version: 1, tasks: next }))
    ) {
      throw new TasksStoreError("tasks_failed", "La tarea no se pudo guardar en el disco.")
    }
    this.#tasks = next
  }

  #load(): readonly Task[] {
    if (this.#dir === undefined) return []
    const stored = readRecord(this.#dir, TASKS_FILE)
    if (stored === undefined) return []
    const parsed = parseTasks(stored.version === 1 ? stored.tasks : undefined)
    if (parsed.ok) return parsed.value
    setRecordAside(this.#dir, TASKS_FILE, "not a valid task list")
    return []
  }
}
