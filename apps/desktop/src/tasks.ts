import {
  parseTaskCommand,
  parseTasks,
  TASKS_BACKEND_REFUSALS,
  type TasksOutcome,
  type TasksRefusalCode,
} from "@aivora/contracts"

export const TASKS_PATH = "/tasks"
export const TASKS_TIMEOUT_MS = 30_000

export interface TasksClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
}

export interface TasksClient {
  list(): Promise<TasksOutcome>
  change(command?: unknown): Promise<TasksOutcome>
}

function refuse(code: TasksRefusalCode, message: string): TasksOutcome {
  return { ok: false, refusal: { code, message } }
}

async function outcomeOf(response: Response): Promise<TasksOutcome> {
  const failed = refuse("tasks_failed", "La respuesta de las tareas no se pudo leer.")
  let body: { tasks?: unknown; error?: unknown; message?: unknown } | null
  try {
    body = (await response.json()) as typeof body
  } catch {
    return failed
  }
  if (response.ok) {
    const parsed = parseTasks(body?.tasks)
    return parsed.ok ? { ok: true, tasks: parsed.value } : failed
  }
  const code = TASKS_BACKEND_REFUSALS.find((candidate) => candidate === body?.error)
  return code !== undefined && typeof body?.message === "string"
    ? refuse(code, body.message)
    : failed
}

export function createTasksClient(options: TasksClientOptions): TasksClient {
  const doFetch = options.fetch ?? fetch

  async function call(method: "GET" | "POST", body?: unknown): Promise<TasksOutcome> {
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("no_backend", "El backend no ha arrancado.")
    let response: Response
    try {
      response = await doFetch(new URL(TASKS_PATH, baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? TASKS_TIMEOUT_MS),
      })
    } catch {
      return refuse("backend_unreachable", "No se pudo contactar con el backend.")
    }
    return outcomeOf(response)
  }

  return {
    list: () => call("GET"),
    async change(command) {
      const parsed = parseTaskCommand(command)
      return parsed.ok ? call("POST", parsed.value) : refuse("malformed_request", parsed.error)
    },
  }
}
