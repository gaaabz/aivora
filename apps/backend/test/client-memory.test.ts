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
import type { MemoryService } from "../src/memory/memory-service.ts"
import { redactMemory } from "../src/memory/redact.ts"

interface Row {
  id: number
  project: string
  type: string
  title: string
  content: string
  revision_count: number
  created_at: string
  updated_at: string
}

const AT = "2026-12-22 10:00:00"

let observations: Row[]
let prompts: { id: number; project: string; content: string; created_at: string }[]
let ended: string[]
let mode: "ok" | "refuse" | "hang"

beforeEach(() => {
  observations = []
  prompts = []
  ended = []
  mode = "ok"
  vi.spyOn(process.stderr, "write").mockReturnValue(true)
  vi.stubGlobal("fetch", engram)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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
    expect(await memoryEntries(service, { clientId: "sol", query: "campana" })).toMatchObject({
      total: 1,
      entries: [{ kind: "memory", text: "Campaña de otoño", at: "2026-12-22T10:00:00Z" }],
    })
    await memoryEntries(service, { clientId: "sol", forget: { kind: "memory", id: 2 } })
    expect(observations).toHaveLength(2)
    await memoryEntries(service, { clientId: "sol", forget: { kind: "memory", id: 1 } })
    expect(observations.map(({ content }) => content)).toEqual(["Campaña de verano"])
  })

  it("deletes everything of one client and says what remains", async () => {
    await saveFor("sol", "uno")
    await saveFor("luna", "dos")
    const service = serviceWith({ purge: async () => "Queda una copia." })
    expect(await memoryEntries(service, { clientId: "sol", forget: "all" })).toMatchObject({
      total: 0,
      remains: "Queda una copia.",
    })
    expect(observations.map(({ content }) => content)).toEqual(["dos"])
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
