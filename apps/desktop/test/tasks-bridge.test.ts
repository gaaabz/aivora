import { describe, expect, it } from "vitest"

import { createBridge } from "../src/bridge.ts"
import { TASKS_CHANGE_CHANNEL, TASKS_LIST_CHANNEL } from "../src/channels.ts"
import { createTasksClient } from "../src/tasks.ts"

const TASKS = [
  {
    id: "t1",
    title: "Enviar reporte",
    notes: "",
    revision: 1,
    history: [{ kind: "created", by: "person", at: "2026-12-22T10:00:00.000Z" }],
  },
]
const COMMAND = { kind: "complete", taskId: "t1", revision: 1 } as const

describe("the tasks bridge", () => {
  it("uses two fixed channels", async () => {
    const calls: unknown[][] = []
    const bridge = createBridge(async (...args) => {
      calls.push(args)
      return { ok: true, tasks: TASKS }
    })
    await expect(bridge.listTasks()).resolves.toEqual({ ok: true, tasks: TASKS })
    await bridge.changeTask(COMMAND)
    expect(calls).toEqual([[TASKS_LIST_CHANNEL], [TASKS_CHANGE_CHANNEL, COMMAND]])
  })
})

describe("main's tasks client", () => {
  function clientWith(answer: () => Response) {
    const requests: { url: string; init: RequestInit | undefined }[] = []
    const client = createTasksClient({
      baseUrl: () => "http://127.0.0.1:1",
      token: () => "launch-token",
      origin: () => "http://localhost:5173",
      fetch: (async (url: URL | string, init?: RequestInit) => {
        requests.push({ url: String(url), init })
        return answer()
      }) as typeof fetch,
    })
    return { client, requests }
  }

  it("lists and changes with this launch's bearer and the renderer origin", async () => {
    const { client, requests } = clientWith(() => Response.json({ tasks: TASKS }))
    await expect(client.list()).resolves.toEqual({ ok: true, tasks: TASKS })
    await expect(client.change(COMMAND)).resolves.toEqual({ ok: true, tasks: TASKS })
    expect(requests.map(({ init }) => init?.method)).toEqual(["GET", "POST"])
    expect(requests[1]?.url).toBe("http://127.0.0.1:1/tasks")
    expect(requests[1]?.init?.body).toBe(JSON.stringify(COMMAND))
    expect(requests[1]?.init?.headers).toMatchObject({
      authorization: "Bearer launch-token",
      origin: "http://localhost:5173",
    })
  })

  it("refuses a malformed change without a request", async () => {
    const { client, requests } = clientWith(() => Response.json({}))
    await expect(client.change({ kind: "nope" })).resolves.toMatchObject({
      ok: false,
      refusal: { code: "malformed_request" },
    })
    expect(requests).toHaveLength(0)
  })

  it("tells an old revision apart and hides an answer it cannot read", async () => {
    const stale = clientWith(() =>
      Response.json({ error: "stale_revision", message: "Cambió." }, { status: 409 }),
    )
    await expect(stale.client.change(COMMAND)).resolves.toEqual({
      ok: false,
      refusal: { code: "stale_revision", message: "Cambió." },
    })
    for (const answer of [
      () => new Response("unauthorized", { status: 401 }),
      () => Response.json({ tasks: [{}] }),
      () => Response.json(null),
    ]) {
      await expect(clientWith(answer).client.list()).resolves.toMatchObject({
        ok: false,
        refusal: { code: "tasks_failed" },
      })
    }
  })
})
