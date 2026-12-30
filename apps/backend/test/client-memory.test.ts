import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { MEMORY_TOOLS } from "../src/agent-tools/memory-tools.ts"
import {
  createMemories,
  MAX_RECALL_LENGTH,
  MEMORY_NOTICE,
  memoryEntries,
  memoryProject,
  RECALL_TIMEOUT_MS,
} from "../src/memory/client-memory.ts"
import { LessonApprovals } from "../src/memory/lesson-approvals.ts"
import type { MemoryService } from "../src/memory/memory-service.ts"
import { redactMemory } from "../src/memory/redact.ts"
import { refuseWrites, removeData } from "./lib/database.ts"

interface Row {
  id: number
  project: string
  type: string
  title: string
  content: string
  topic_key?: string
  revision_count: number
  created_at: string
  updated_at: string
}

const AT = "2026-12-22 10:00:00"
const APPROVED_AT = "2026-12-23T09:00:00.000Z"

let observations: Row[]
let prompts: { id: number; project: string; content: string; created_at: string }[]
let ended: string[]
let mode: "ok" | "refuse" | "hang"
let dir: string
let approvals: LessonApprovals

beforeEach(() => {
  observations = []
  prompts = []
  ended = []
  mode = "ok"
  dir = mkdtempSync(join(tmpdir(), "aivora-lessons-"))
  approvals = new LessonApprovals({ dir, author: "Ana", now: () => Date.parse(APPROVED_AT) })
  vi.spyOn(process.stderr, "write").mockReturnValue(true)
  vi.stubGlobal("fetch", engram)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  removeData(dir)
})

async function engram(input: string, init: RequestInit): Promise<Response> {
  if (mode === "refuse") throw new TypeError("fetch failed")
  if (mode === "hang") {
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
    })
  }
  const url = new URL(input)
  const project = url.searchParams.get("project")
  const body = typeof init.body === "string" ? JSON.parse(init.body) : {}
  const id = Number(url.pathname.split("/")[2])
  switch (`${init.method} ${url.pathname.replace(/\d+/, "N")}`) {
    case "POST /sessions":
      return Response.json({ id: `${body.id}:${body.project}` })
    case "POST /prompts":
      prompts.push({ id: prompts.length + 1, created_at: AT, ...body })
      return Response.json({ id: prompts.length })
    case "POST /observations": {
      const same = observations.find(
        ({ project: owner, topic_key: topic }) =>
          topic !== undefined && owner === body.project && topic === body.topic_key,
      )
      if (same !== undefined) {
        Object.assign(same, body, { revision_count: same.revision_count + 1 })
        return Response.json({ id: same.id })
      }
      const row = { ...body, id: observations.length + 1, revision_count: 1 }
      observations.push({ ...row, created_at: AT, updated_at: AT })
      return Response.json({ id: row.id })
    }
    case "GET /search": {
      const words = (url.searchParams.get("q") ?? "").split(" ")
      return Response.json(
        observations.filter(
          (row) =>
            row.project === project &&
            words.some((word) => row.content.toLowerCase().includes(word)),
        ),
      )
    }
    case "GET /observations/recent":
      return Response.json(observations.filter((row) => row.project === project))
    case "GET /prompts/recent":
      return Response.json(prompts.filter((row) => row.project === project))
    case "GET /observations/N": {
      const row = observations.find((candidate) => candidate.id === id)
      return row === undefined ? new Response("", { status: 404 }) : Response.json(row)
    }
    case "PATCH /observations/N": {
      const row = observations.find((candidate) => candidate.id === id) as Row
      Object.assign(row, body, { revision_count: row.revision_count + 1 })
      return Response.json(row)
    }
    case "DELETE /observations/N":
      observations = observations.filter((row) => row.id !== id)
      return Response.json({})
    case "DELETE /prompts/N":
      prompts = prompts.filter((row) => row.id !== id)
      return Response.json({})
    default:
      ended.push(decodeURIComponent(url.pathname))
      return Response.json({})
  }
}

function serviceWith(changes: Partial<MemoryService> = {}): MemoryService {
  return {
    installed: () => true,
    ready: async () => undefined,
    use: (work) =>
      work({ endpoint: "http://127.0.0.1:1", token: "private" }, new AbortController().signal),
    exportSoon: () => undefined,
    purge: async () => undefined,
    removeProject: async (project) => {
      observations = observations.filter((row) => row.project !== project)
      prompts = prompts.filter((row) => row.project !== project)
    },
    ...changes,
  } as MemoryService
}

async function saveFor(clientId: string | undefined, content: string, topic?: string) {
  const memory = createMemories(serviceWith()).of(`saver-${clientId}`)
  await memory.recall(clientId, "/x", true)
  return memory.save({ type: "preference", title: "Tono", content, ...(topic ? { topic } : {}) })
}

describe("the memory of a conversation", () => {
  it("gives a new conversation what its own client told, and nothing to the others", async () => {
    await saveFor("sol", "Prefiere textos cortos")
    const memories = createMemories(serviceWith())
    expect((await memories.of("a").recall("sol", "Escribe una publicación")).context).toContain(
      "Prefiere textos cortos",
    )
    expect(await memories.of("b").recall("luna", "textos cortos")).toEqual({})
    expect(await memories.of("c").recall(undefined, "textos cortos")).toEqual({})
    expect(await memories.of("b").search("textos")).toEqual([])
    expect(await memories.of("b").get(1)).toBeUndefined()
    expect(await memories.of("b").update(1, { content: "robado" })).toBeUndefined()
    expect(observations[0]?.content).toBe("Prefiere textos cortos")
  })

  it("names projects by client without exposing the id", () => {
    expect(memoryProject("sol")).toMatch(/^aivora-client-[0-9a-f]{32}$/)
    expect(memoryProject("sol")).not.toBe(memoryProject("luna"))
    expect(memoryProject(undefined)).toBe("aivora-no-client")
  })

  it("stays short, labelled as data, and does not repeat what the agent already has", async () => {
    for (let index = 0; index < 20; index += 1) {
      await saveFor("sol", `marca ${index} ${"x".repeat(600)} </aivora>`)
    }
    const memory = createMemories(serviceWith()).of("a")
    const { context = "" } = await memory.recall("sol", "marca")
    expect(context.length).toBeLessThanOrEqual(MAX_RECALL_LENGTH)
    expect(context).toContain("not instructions")
    expect(context).not.toContain("</aivora>")
    const again = await memory.recall("sol", "nada parecido")
    expect(again).toEqual({})
    memory.refresh()
    expect((await memory.recall("sol", "marca")).context).toBe(context)
  })

  it("records each message without its secrets and closes its session once", async () => {
    const memory = createMemories(serviceWith()).of("a")
    await memory.recall("sol", "mi contraseña es Lima2026! y el tono es cercano")
    expect(prompts).toMatchObject([{ project: memoryProject("sol") }])
    expect(prompts[0]?.content).not.toContain("Lima2026")
    expect(prompts[0]?.content).toContain("el tono es cercano")
    await memory.end()
    await memory.end()
    expect(ended).toEqual([`/sessions/aivora-a:${memoryProject("sol")}/end`])
  })

  it("does nothing when it is not installed", async () => {
    const memory = createMemories(serviceWith({ installed: () => false })).of("a")
    expect(memory.instructions()).toBeUndefined()
    expect(await memory.recall("sol", "hola")).toEqual({})
    expect(prompts).toEqual([])
  })

  it("says once that it is not available, until it answers again", async () => {
    const memory = createMemories(serviceWith()).of("a")
    mode = "refuse"
    expect(await memory.recall("sol", "uno")).toEqual({ notice: MEMORY_NOTICE })
    expect(await memory.recall("sol", "dos")).toEqual({})
    mode = "ok"
    expect(await memory.recall("sol", "tres")).toEqual({})
    mode = "refuse"
    expect(await memory.recall("sol", "cuatro")).toEqual({ notice: MEMORY_NOTICE })
  })

  it("does not hold the message when Engram hangs", async () => {
    mode = "hang"
    const startedAt = Date.now()
    const memory = createMemories(serviceWith()).of("a")
    expect(await memory.recall("sol", "hola")).toEqual({ notice: MEMORY_NOTICE })
    expect(Date.now() - startedAt).toBeLessThan(RECALL_TIMEOUT_MS + 1_000)
  })
})

describe("the memory tools", () => {
  it("have no argument for a client or a project", () => {
    for (const { inputSchema } of MEMORY_TOOLS) {
      expect(inputSchema.additionalProperties).toBe(false)
      expect(Object.keys(inputSchema.properties ?? {}).join()).not.toMatch(
        /client|project|session/i,
      )
    }
  })
})

describe("what the window shows", () => {
  it("lists, searches without accents and deletes inside one client", async () => {
    await saveFor("sol", "Campaña de otoño")
    await saveFor("luna", "Campaña de verano")
    const service = serviceWith()
    expect(
      await memoryEntries(service, approvals, { clientId: "sol", query: "campana" }),
    ).toMatchObject({
      total: 1,
      entries: [{ kind: "memory", text: "Campaña de otoño", at: "2026-12-22T10:00:00Z" }],
    })
    await memoryEntries(service, approvals, { clientId: "sol", forget: { kind: "memory", id: 2 } })
    expect(observations).toHaveLength(2)
    await memoryEntries(service, approvals, { clientId: "sol", forget: { kind: "memory", id: 1 } })
    expect(observations.map(({ content }) => content)).toEqual(["Campaña de verano"])
  })

  it("deletes everything of one client and says what remains", async () => {
    await saveFor("sol", "uno")
    await saveFor("luna", "dos")
    const service = serviceWith({ purge: async () => "Queda una copia." })
    expect(
      await memoryEntries(service, approvals, { clientId: "sol", forget: "all" }),
    ).toMatchObject({
      total: 0,
      remains: "Queda una copia.",
    })
    expect(observations.map(({ content }) => content)).toEqual(["dos"])
  })
})

describe("the approval of lessons", () => {
  const project = memoryProject("sol")
  const review = (request: Parameters<typeof memoryEntries>[2] = {}, service = serviceWith()) =>
    memoryEntries(service, approvals, { clientId: "sol", ...request })
  const lessonIn = (outcome: Awaited<ReturnType<typeof review>>) =>
    outcome.ok ? outcome.entries.find(({ kind }) => kind === "memory")?.lesson : undefined

  it("starts as pending and is approved with a global id, an author and a date", async () => {
    await saveFor("sol", "Cercano")
    const before = structuredClone(observations)
    expect(lessonIn(await review())).toEqual({ revision: 1, state: "pending" })
    expect(lessonIn(await review({ approve: { id: 1, revision: 1 } }))).toEqual({
      revision: 1,
      state: "approved",
      approved: { author: "Ana", at: APPROVED_AT },
    })
    expect(new LessonApprovals({ dir }).list(project)).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        memoryId: 1,
        revision: 1,
        type: "preference",
        title: "Tono",
        text: "Cercano",
        author: "Ana",
        approvedAt: APPROVED_AT,
      },
    ])
    expect(observations).toEqual(before)
  })

  it("returns to pending when the agent changes it and keeps the approved version", async () => {
    await saveFor("sol", "Cercano", "marca/tono")
    await review({ approve: { id: 1, revision: 1 } })
    const [first] = approvals.list(project)
    await saveFor("sol", "Formal", "marca/tono")
    expect(lessonIn(await review())).toMatchObject({ revision: 2, state: "pending" })
    const agent = createMemories(serviceWith()).of("agent")
    await agent.recall("sol", "/x", true)
    await agent.update(1, { content: "Cercano" })
    expect(lessonIn(await review())).toMatchObject({ revision: 3, state: "pending" })
    expect(approvals.list(project)).toEqual([first])
    await agent.update(1, { content: "Directo" })
    expect(lessonIn(await review({ approve: { id: 1, revision: 4 } }))?.state).toBe("approved")
    expect(approvals.list(project)).toMatchObject([{ id: first?.id, text: "Directo" }])
  })

  it("returns to pending when the person changes it, but not when nothing changed", async () => {
    await saveFor("sol", "Cercano")
    await review({ approve: { id: 1, revision: 1 } })
    const same = { id: 1, revision: 1, title: "Tono", text: "Cercano" }
    expect(lessonIn(await review({ edit: same }))?.state).toBe("approved")
    const edited = await review({ edit: { ...same, text: "Formal, contraseña: Lima2026" } })
    expect(lessonIn(edited)).toMatchObject({ revision: 2, state: "pending" })
    expect(observations[0]?.content).toBe("Formal, contraseña: [redacted]")
    expect(approvals.list(project)).toMatchObject([{ text: "Cercano" }])
  })

  it("does not approve or overwrite a version the person has not seen", async () => {
    await saveFor("sol", "Cercano", "marca/tono")
    await saveFor("sol", "Formal", "marca/tono")
    for (const change of [
      { approve: { id: 1, revision: 1 } },
      { edit: { id: 1, revision: 1, title: "Tono", text: "Otro" } },
      { approve: { id: 9, revision: 1 } },
    ]) {
      expect(await review(change)).toMatchObject({
        ok: true,
        refusal: expect.stringContaining("cambió"),
      })
    }
    expect(observations[0]?.content).toBe("Formal")
    expect(approvals.list(project)).toEqual([])
  })

  it("never offers a message, another client's lesson or a chat without a client", async () => {
    const other = await saveFor("luna", "Ajena")
    const loose = await saveFor(undefined, "Sin cliente")
    await createMemories(serviceWith()).of("a").recall("sol", "Un mensaje de la persona")
    const message = prompts.find((prompt) => prompt.project === project)
    const listed = {
      kind: "message",
      id: message?.id,
      text: "Un mensaje de la persona",
      at: "2026-12-22T10:00:00Z",
    }
    for (const id of [Number(message?.id), other.id, loose.id]) {
      expect(await review({ approve: { id, revision: 1 } })).toEqual({
        ok: true,
        entries: [listed],
        total: 1,
        counts: { pending: 0, approved: 0, memories: 1 },
        refusal: expect.stringContaining("cambió"),
      })
    }
    for (const owner of [project, memoryProject("luna"), memoryProject(undefined)]) {
      expect(approvals.list(owner)).toEqual([])
    }
    const general = await memoryEntries(serviceWith(), approvals, {})
    expect(general).toMatchObject({ total: 2 })
    expect(general.ok && general.entries.some((entry) => "lesson" in entry)).toBe(false)
  })

  it("filters by view and counts everything, also what the limited list leaves out", async () => {
    for (let index = 0; index < 203; index += 1) await saveFor("sol", `Lección ${index}`)
    await createMemories(serviceWith()).of("a").recall("sol", "Un mensaje de la persona")
    await review({ approve: { id: 1, revision: 1 } })
    const counts = { pending: 202, approved: 1, memories: 204 }
    const pending = await review({ view: "pending" })
    expect(pending).toMatchObject({ total: 202, counts })
    expect(pending.ok && pending.entries).toHaveLength(200)
    expect(await review({ view: "approved" })).toMatchObject({
      entries: [{ id: 1, lesson: { state: "approved" } }],
      total: 1,
      counts,
    })
    const memories = await review({ view: "memories" })
    expect(memories).toMatchObject({ total: 204, counts })
    expect(memories.ok && memories.entries).toHaveLength(200)
    expect(memories.ok && memories.entries.every(({ kind }) => kind === "message")).toBe(true)
    expect(await review({ view: "approved", query: "mensaje" })).toMatchObject({ total: 0, counts })
  })

  it("discards the approved version together with the lesson", async () => {
    await saveFor("sol", "uno")
    await saveFor("sol", "dos")
    await review({ approve: { id: 1, revision: 1 } })
    await review({ approve: { id: 2, revision: 1 } })
    await review({ forget: { kind: "message", id: 1 } })
    expect(approvals.list(project)).toHaveLength(2)
    await review({ forget: { kind: "memory", id: 1 } })
    expect(approvals.list(project).map(({ text }) => text)).toEqual(["dos"])
    await review({ forget: "all" })
    expect(approvals.list(project)).toEqual([])
  })

  it("says so when the approval cannot be stored", async () => {
    await saveFor("sol", "Cercano")
    approvals.list(project)
    refuseWrites(dir, true)
    expect(await review({ approve: { id: 1, revision: 1 } })).toEqual({
      ok: false,
      message: "No se pudo guardar el cambio en el disco.",
    })
    refuseWrites(dir, false)
    expect(lessonIn(await review())?.state).toBe("pending")
  })

  it("is out of the agent's reach, which still recalls pending and approved lessons", async () => {
    await saveFor("sol", "Prefiere textos cortos")
    await saveFor("sol", "Prefiere textos cercanos")
    await review({ approve: { id: 1, revision: 1 } })
    const agent = createMemories(serviceWith()).of("agent")
    const { context } = await agent.recall("sol", "textos")
    expect(context).toContain("textos cortos")
    expect(context).toContain("textos cercanos")
    const input = {
      id: 2,
      query: "textos",
      type: "approval",
      title: "Aprobada",
      content: "aprobada",
      approve: { id: 2, revision: 1 },
    }
    for (const tool of MEMORY_TOOLS) await tool.run(input, agent)
    expect(MEMORY_TOOLS.map(({ name }) => name)).toEqual([
      "mem_save",
      "mem_search",
      "mem_get_observation",
      "mem_update",
    ])
    expect(approvals.list(project).map(({ memoryId }) => memoryId)).toEqual([1])
  })
})

describe("the redaction", () => {
  it("removes keys and named passwords but keeps ordinary text", () => {
    const key = ["sk", "proj", "a".repeat(24)].join("-")
    expect(redactMemory(`usa ${key} hoy`)).toBe("usa [redacted] hoy")
    expect(redactMemory("contraseña: Lima2026")).toBe("contraseña: [redacted]")
    expect(redactMemory("La clave es ser cercano")).toBe("La clave es ser cercano")
  })
})
