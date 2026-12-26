import { parseTaskCommand, type TasksRefusalCode } from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import { PERSON, type TasksStore, TasksStoreError } from "./tasks-store.ts"

export const TASKS_PATH = "/tasks"
export const MAX_TASK_REQUEST_BYTES = 256 * 1024

const STATUS_OF: Partial<Record<TasksRefusalCode, number>> = {
  malformed_request: 400,
  unknown_client: 404,
  unknown_task: 404,
  not_allowed: 403,
  stale_revision: 409,
  invalid_transition: 409,
}

function refusal(error: TasksRefusalCode, message: string): RouteAnswer {
  return { status: STATUS_OF[error] ?? 500, body: JSON.stringify({ error, message }) }
}

export function answerTasksList(
  store: TasksStore,
  change: () => unknown = () => undefined,
): RouteAnswer {
  try {
    change()
    return { status: 200, body: JSON.stringify({ tasks: store.list() }) }
  } catch (error) {
    return error instanceof TasksStoreError
      ? refusal(error.code, error.message)
      : refusal("tasks_failed", "Las tareas no se pudieron leer.")
  }
}

export function answerTaskChange(store: TasksStore, rawBody: string): RouteAnswer {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return refusal("malformed_request", "El cambio de la tarea no es válido.")
  }
  const parsed = parseTaskCommand(body)
  if (!parsed.ok) return refusal("malformed_request", parsed.error)
  return answerTasksList(store, () => store.apply(PERSON, parsed.value))
}
