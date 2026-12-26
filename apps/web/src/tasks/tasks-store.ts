import type { Task, TaskCommand, TasksBridge, TasksOutcome } from "@aivora/contracts"

export interface TasksState {
  readonly status: "loading" | "ready" | "error"
  readonly tasks: readonly Task[]
  readonly error?: string
}

export interface TasksStore {
  getSnapshot(): TasksState
  subscribe(listener: () => void): () => void
  readonly load: () => Promise<void>
  readonly change: (command: TaskCommand) => Promise<TasksOutcome>
}

export const NO_TASKS_BRIDGE_MESSAGE = "Esta ventana no puede acceder a las tareas."

export const STALE_TASK_MESSAGE =
  "La tarea cambió mientras la tenías abierta. Ya está al día: repite el cambio si aún hace falta."

export const LOADING_TASKS: TasksState = { status: "loading", tasks: [] }

export function readTasksBridge(candidate: unknown): TasksBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  const { listTasks, changeTask } = candidate as Partial<TasksBridge>
  return typeof listTasks === "function" && typeof changeTask === "function"
    ? (candidate as TasksBridge)
    : undefined
}

export function createTasksStore(
  bridge: TasksBridge | undefined,
  initial: TasksState = LOADING_TASKS,
): TasksStore {
  let state = initial
  let queue: Promise<unknown> = Promise.resolve()
  const listeners = new Set<() => void>()

  const set = (next: TasksState): void => {
    state = next
    for (const listener of listeners) listener()
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task)
    queue = result.catch(() => undefined)
    return result
  }

  async function request(
    call: (bridge: TasksBridge) => Promise<TasksOutcome>,
  ): Promise<TasksOutcome> {
    if (bridge === undefined) {
      return { ok: false, refusal: { code: "no_backend", message: NO_TASKS_BRIDGE_MESSAGE } }
    }
    try {
      const outcome = await call(bridge)
      if (outcome.ok) set({ status: "ready", tasks: outcome.tasks })
      return outcome
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, refusal: { code: "tasks_failed", message } }
    }
  }

  async function refresh(): Promise<boolean> {
    const outcome = await request((target) => target.listTasks())
    if (!outcome.ok) {
      set({ status: "error", tasks: state.tasks, error: outcome.refusal.message })
    }
    return outcome.ok
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load: () =>
      enqueue(async () => {
        await refresh()
      }),
    change: (command) =>
      enqueue(async () => {
        const outcome = await request((target) => target.changeTask(command))
        if (outcome.ok) return outcome
        const reloaded = await refresh()
        return reloaded && outcome.refusal.code === "stale_revision"
          ? { ok: false, refusal: { code: "stale_revision", message: STALE_TASK_MESSAGE } }
          : outcome
      }),
  }
}
