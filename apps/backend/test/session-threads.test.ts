import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { storedThreads } from "../src/database.ts"
import type { ProviderAdapter } from "../src/providers/adapter.ts"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { startServer } from "../src/server.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { answerSessionPost, openSessionEvents } from "../src/session/routes.ts"
import { StateStore } from "../src/session/state-store.ts"
import { IDLE_RELEASE_MS, SessionThreads } from "../src/session/threads.ts"
import { removeData } from "./lib/database.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) removeData(dir)
})

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aivora-threads-"))
  dirs.push(dir)
  return dir
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

function sharedAdapter(broker: RequestBroker) {
  const byThread = new Map<string, FakeAdapter>()
  const of = (threadId: string): FakeAdapter => {
    const known = byThread.get(threadId)
    if (known !== undefined) return known
    const created = new FakeAdapter(broker, { thread: threadId })
    byThread.set(threadId, created)
    return created
  }
  const adapter: ProviderAdapter = {
    provider: "claude",
    start: (input) => of(input.threadId).start(input),
    resume: (input) => of(input.threadId).resume(input),
    sendTurn: (input) => of(input.threadId).sendTurn(input),
    interrupt: (threadId) => of(threadId).interrupt(),
    respond: (threadId, requestId, response) => of(threadId).respond(threadId, requestId, response),
    close: (threadId) => of(threadId).close(threadId),
    events: (threadId) => of(threadId).events(threadId),
    hasBackgroundWork: (threadId) => of(threadId).backgroundWork,
    onBackgroundWork: (threadId, listener) => {
      of(threadId).backgroundChanged = listener
    },
  }
  return { adapter, of }
}

function build(dir?: string, now?: () => number) {
  const broker = new RequestBroker()
  const { adapter, of } = sharedAdapter(broker)
  const threads = new SessionThreads({
    ...(dir === undefined ? {} : { dir }),
    ...(now === undefined ? {} : { now }),
    create: (threadId, dir, onChange) =>
      new SessionOrchestrator({
        adapters: { claude: adapter },
        broker,
        store: new StateStore({
          selection: SELECTION,
          ...(dir === undefined ? {} : { dir, threadId }),
        }),
        cwd: process.cwd(),
        threadId,
        onChange,
      }),
  })
  const post = async (path: string, body: object) =>
    JSON.parse((await answerSessionPost(threads, path, JSON.stringify(body))).body) as {
      ok: boolean
      refusal?: { code: string }
    }
  return { threads, of, post }
}

function texts(threads: SessionThreads, id: string): string[] {
  return (threads.get(id)?.snapshot().items ?? []).flatMap((item) =>
    item.type === "user_message" ? [item.text] : [],
  )
}

describe("the images of a conversation", () => {
  it("are served by id after a restart, only to their own conversation, and go with it", async () => {
    const dir = dataDir()
    const image = { name: "image.png", mimeType: "image/png" }
    const attachments = [
      { ...image, data: "aGk=" },
      { ...image, data: "aG9sYQ==" },
      { name: "n.md", mimeType: "text/markdown", data: "aG9sYQ==" },
    ]
    const first = build(dir)
    await first.post("/session/prompt", { threadId: "new-1", text: "uno", attachments })
    await first.post("/session/prompt", { threadId: "new-2", text: "dos" })
    await settle()
    first.of("new-1").finish()
    first.of("new-2").finish()
    await settle()
    await first.threads.close()

    const { threads, post } = build(dir)
    const items = threads.get("new-1")?.snapshot().items ?? []
    expect(JSON.stringify(items)).not.toContain("aGk=")
    const shown = items.flatMap((item) =>
      item.type === "user_message" ? (item.attachments ?? []) : [],
    )
    expect(shown).toEqual([
      { ...image, id: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { ...image, id: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { name: "n.md", mimeType: "text/markdown" },
    ])
    const headers = { authorization: "Bearer launch", origin: "http://localhost:5173" }
    const server = await startServer({
      token: "launch",
      allowedOrigins: [headers.origin],
      orchestrator: threads,
    })
    const read = (
      thread: string,
      id = shown[0]?.id ?? "",
      sent: Record<string, string> = headers,
    ) =>
      fetch(
        `http://127.0.0.1:${server.port}/session/attachments?${new URLSearchParams({ thread, id })}`,
        { headers: sent },
      )
    try {
      expect(await (await read("new-1")).text()).toBe("hi")
      expect(await (await read("new-1", shown[1]?.id)).text()).toBe("hola")
      expect((await read("new-2")).status).toBe(404)
      expect((await read("new-9")).status).toBe(404)
      expect((await read("new-1", "../session-state.json")).status).toBe(404)
      expect((await read("new-1", undefined, { origin: headers.origin })).status).toBe(401)
      expect((await read("new-1", undefined, { ...headers, origin: "http://x" })).status).toBe(401)
      expect(await post("/session/delete", { threadId: "new-1" })).toMatchObject({ ok: true })
      expect((await read("new-1")).status).toBe(404)
      expect(existsSync(join(dir, "threads", "new-1"))).toBe(false)
    } finally {
      await server.close()
    }
  })
})

describe("separate conversations", () => {
  it("gives a new conversation its own provider session and keeps the previous one", async () => {
    const { threads, of, post } = build()
    await post("/session/prompt", { text: "one" })
    await settle()
    await post("/session/prompt", { text: "two", threadId: "new-1" })
    await settle()
    expect(of("main").calls).toEqual(["start:one"])
    expect(of("new-1").calls).toEqual(["start:two"])
    expect(texts(threads, "main")).toEqual(["one"])
    expect(texts(threads, "new-1")).toEqual(["two"])

    await post("/session/interrupt", { threadId: "new-1" })
    await settle()
    expect(of("main").calls).toEqual(["start:one"])
    expect(threads.list().map(({ id, title, status }) => [id, title, status])).toEqual(
      expect.arrayContaining([
        ["main", "one", "running"],
        ["new-1", "two", "interrupted"],
      ]),
    )
  })

  it("brings every conversation back after a restart with its own session", async () => {
    const dir = dataDir()
    const first = build(dir)
    for (const [text, threadId] of [
      ["one", "main"],
      ["two", "new-1"],
    ] as const) {
      await first.post("/session/prompt", { text, threadId })
      await settle()
      first.of(threadId).finish()
      await settle()
    }
    await first.threads.close()

    const second = build(dir)
    expect(second.threads.list().map(({ id }) => id)).toEqual(
      expect.arrayContaining(["main", "new-1"]),
    )
    expect(texts(second.threads, "new-1")).toEqual(["two"])
    await second.post("/session/prompt", { text: "again", threadId: "new-1" })
    await settle()
    expect(second.of("new-1").calls).toEqual(["resume:native-1:again"])
    expect(second.of("main").calls).toEqual([])
  })

  it("archives a conversation, keeps it after a restart and brings it back on a new message", async () => {
    const dir = dataDir()
    const first = build(dir)
    await first.post("/session/prompt", { text: "one", threadId: "new-1" })
    await settle()
    const archive = { threadId: "new-1", archived: true }
    expect(await first.post("/session/archive", archive)).toMatchObject({
      refusal: { code: "validation_error" },
    })
    first.of("new-1").finish()
    await settle()
    expect(await first.post("/session/archive", archive)).toMatchObject({ ok: true })
    await first.threads.close()

    const second = build(dir)
    expect(second.threads.list()[0]?.archivedAt).toBeTypeOf("string")
    expect(texts(second.threads, "new-1")).toEqual(["one"])
    await second.post("/session/prompt", { text: "again", threadId: "new-1" })
    await settle()
    expect(second.threads.list()[0]?.archivedAt).toBeUndefined()
  })

  it("deletes only the asked conversation, and not while its agent works", async () => {
    const dir = dataDir()
    const first = build(dir)
    for (const threadId of ["main", "new-1", "new-2"]) {
      await first.post("/session/prompt", { text: threadId, threadId })
      await settle()
    }
    expect(await first.post("/session/delete", { threadId: "new-1" })).toMatchObject({
      refusal: { code: "validation_error" },
    })
    for (const threadId of ["main", "new-1", "new-2"]) first.of(threadId).finish()
    await settle()
    expect(await first.post("/session/delete", {})).toMatchObject({
      refusal: { code: "malformed_request" },
    })
    expect(await first.post("/session/delete", { threadId: "new-1" })).toMatchObject({ ok: true })
    expect([...storedThreads(dir)].sort()).toEqual(["main", "new-2"])
    expect(await first.post("/session/delete", { threadId: "main" })).toMatchObject({ ok: true })
    expect(first.threads.list().map(({ id }) => id)).toEqual(["new-2"])
    await first.threads.close()

    const second = build(dir)
    expect(second.threads.list().map(({ id }) => id)).toEqual(["new-2"])
    expect(texts(second.threads, "main")).toEqual([])
    expect(texts(second.threads, "new-2")).toEqual(["new-2"])
  })

  it("streams the thread that was asked for, with the list of conversations", async () => {
    const { threads, post } = build()
    const frames: string[] = []
    const release = openSessionEvents(threads, undefined, (chunk) => frames.push(chunk), "new-1")
    await post("/session/prompt", { text: "elsewhere" })
    await post("/session/prompt", { text: "here", threadId: "new-1" })
    await settle()
    release()
    const events = frames.filter((frame) => frame.includes("event: provider.")).join("")
    expect(events).toContain("here")
    expect(events).not.toContain("elsewhere")
    const lists = frames.filter((frame) => frame.startsWith("event: session.threads"))
    expect(lists.at(-1)).toContain('"title":"elsewhere"')
    expect(lists.at(-1)).toContain('"title":"here"')
  })

  it("tells the window when an idle conversation has background work and when it is stopped", async () => {
    const { threads, of, post } = build()
    await post("/session/prompt", { text: "one" })
    await settle()
    of("main").finish()
    await settle()
    const seen: (boolean | undefined)[] = []
    threads.follow(([main]) => seen.push(main?.backgroundWork))
    of("main").backgroundWork = true
    of("main").backgroundChanged()
    expect(seen).toEqual([undefined, true])
    expect(await post("/session/interrupt", {})).toMatchObject({ ok: true })
    expect(of("main").calls.at(-1)).toBe("close")
    expect(seen).toEqual([undefined, true, undefined])
  })

  it("refuses ids that are not threads and never writes outside its folder", async () => {
    const dir = dataDir()
    const { post } = build(dir)
    for (const threadId of ["../evil", "new", "con", 7]) {
      expect(await post("/session/prompt", { text: "one", threadId })).toMatchObject({
        refusal: { code: "malformed_request" },
      })
    }
    expect(await post("/session/interrupt", { threadId: "new-9" })).toMatchObject({
      refusal: { code: "no_session_running" },
    })
    expect(existsSync(join(dir, "threads"))).toBe(false)
    expect(storedThreads(dir)).toEqual([])
  })

  it("lets go of the session of a conversation idle for a while, and resumes it", async () => {
    let now = Date.now()
    const { of, post } = build(undefined, () => now)
    await post("/session/prompt", { text: "one" })
    await settle()
    of("main").finish()
    await settle()
    await post("/session/prompt", { text: "two", threadId: "new-1" })
    await settle()
    expect(of("main").calls).toEqual(["start:one"])
    now += IDLE_RELEASE_MS + 60_000
    of("main").backgroundWork = true
    await post("/session/prompt", { text: "still busy", threadId: "new-1" })
    expect(of("main").calls).toEqual(["start:one"])
    of("main").backgroundWork = false
    await post("/session/prompt", { text: "three", threadId: "new-1" })
    expect(of("main").calls).toEqual(["start:one", "close"])
    expect(of("new-1").calls).not.toContain("close")
    await post("/session/prompt", { text: "back" })
    await settle()
    expect(of("main").calls.at(-1)).toBe("resume:native-1:back")
  })
})
