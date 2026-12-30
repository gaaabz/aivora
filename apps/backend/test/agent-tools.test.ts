import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import type { Piece, UserInputAnswers, UserQuestion, VideoInstallState } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AgentToolError } from "../src/agent-tools/agent-tool.ts"
import { createAgentTools, NO_CLIENT_MESSAGE } from "../src/agent-tools/agent-tools.ts"
import { missingPart } from "../src/agent-tools/install-wait.ts"
import { BrandStore } from "../src/brand/brand-store.ts"
import { BrowserLease } from "../src/browsing/browser-lease.ts"
import { createBrowsing } from "../src/browsing/browsing.ts"
import { ClientsStore } from "../src/clients/clients-store.ts"
import type { RenderDesign } from "../src/designs/design-renderer.ts"
import { createDesignStudio } from "../src/designs/design-studio.ts"
import type { DrawImage } from "../src/images/codex-image.ts"
import { createImageStudio } from "../src/images/image-studio.ts"
import { pngSize } from "../src/images/png.ts"
import { LibraryError, LibraryStore } from "../src/library/library-store.ts"
import { createMediaConverter, type MediaConverter } from "../src/library/media-converter.ts"
import { LotesStore } from "../src/lotes/lotes-store.ts"
import type { ConversationMemory, Memories } from "../src/memory/client-memory.ts"
import { compileClaudeOptions } from "../src/providers/claude/claude-options.ts"
import {
  CLAUDE_TOOL_SERVER,
  claudeToolServer,
  type ToolServerTransport,
} from "../src/providers/claude/claude-tool-server.ts"
import { PERSON, TasksStore } from "../src/tasks/tasks-store.ts"
import { writeTranscript } from "../src/videos/speech.ts"
import { createVideoStudio } from "../src/videos/video-studio.ts"
import { MissingPartError, type VideoSuite } from "../src/videos/video-suite.ts"
import { removeData } from "./lib/database.ts"
import { ttfOf } from "./lib/font.ts"
import { levelsReport } from "./lib/levels.ts"
import { mp4Of } from "./lib/mp4.ts"
import { paintedPng, pngOf, realPng } from "./lib/png.ts"
import { fakeSuite } from "./lib/video-suite.ts"

const PIECE = { network: "facebook", format: "post", text: "Hola", hashtags: ["lima"] }

let dir: string
let sol: string
let luna: string
let clientOf: Record<string, string>
let lotes: LotesStore
let tasks: TasksStore
let library: LibraryStore
let edited: readonly string[]
let graph: string
let mixed: readonly string[]
let stillReport: string | undefined
let levels: string
let suite: VideoSuite
let installWaitMs: number
const converter: MediaConverter = {
  ...createMediaConverter({ tools: () => undefined }),
  work: (_signal, work) =>
    work({
      probe: async () => ({ index: 0, seconds: 8, color: "", rate: "30/1", sound: true }),
      run: async (args, _onSeconds, folder) => {
        if (args.at(-1) === "-") {
          if (args.join(" ").includes("astats")) {
            writeFileSync(join(folder as string, "levels.txt"), levels)
            return
          }
          if (args.join(" ").includes("ebur128")) {
            writeFileSync(join(folder as string, "loudness.txt"), "lavfi.r128.I=-20.0")
            return
          }
          if (stillReport === undefined) throw new Error("unmeasured")
          writeFileSync(join(folder as string, "still.txt"), stillReport)
          return
        }
        edited = args
        graph = args.includes("graph.txt")
          ? readFileSync(join(folder as string, "graph.txt"), "utf8")
          : ""
        const output = args.at(-1)?.replace("file:", "") as string
        if (output === "mix.wav") {
          mixed = args
          writeFileSync(join(folder as string, "loudness.txt"), "lavfi.r128.I=-20.0")
          return
        }
        writeFileSync(
          output,
          output.endsWith(".jpg")
            ? "sheet"
            : mp4Of(1080, 1920, output.endsWith("sound.mp4") ? 6000 : 4000),
        )
      },
      listen: async (_cli, _args, folder) => {
        const text = " {\\\\pos(0,0)}Hola"
        const transcription = [
          { text, offsets: { from: 500, to: 900 }, tokens: [{ text, p: 0.2 }] },
        ]
        writeFileSync(join(folder, "speech.json"), JSON.stringify({ transcription }))
      },
    }),
}
let brand: BrandStore
let draw: DrawImage
let design: RenderDesign
let renders: number
let onRender: () => void
let asked: (readonly UserQuestion[])[]
let reply: (signal: AbortSignal) => Promise<UserInputAnswers | null>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-agent-tools-"))
  const clients = new ClientsStore({ dir })
  const add = (name: string) =>
    clients.save({ name, initials: "CL", color: "#22C55E", brandNotes: "" }).at(-1)?.id as string
  sol = add("Sol")
  luna = add("Luna")
  clientOf = { main: sol }
  lotes = new LotesStore({ dir, clients })
  tasks = new TasksStore({ dir, clients })
  library = new LibraryStore({
    dir,
    clients,
    lotes,
    converter,
    download: async ({ url, accept }) =>
      accept === "text/html"
        ? { url, type: "text/html", body: Buffer.from('<img src="/pan.png" alt="Pan">') }
        : { url, type: "image/png", body: realPng(1080, 1080) },
  })
  brand = new BrandStore({ dir, clients })
  draw = async () => pngOf(1122, 1402)
  design = async () => ({ png: pngOf(1080, 1080), preview: Buffer.from("preview") })
  renders = 0
  stillReport = undefined
  suite = fakeSuite()
  installWaitMs = 60_000
  onRender = () => undefined
  asked = []
  reply = async () => null
})

afterEach(() => {
  removeData(dir)
})

function tools(memories?: Memories) {
  const images = createImageStudio({
    dir,
    draw: (request, signal) => draw(request, signal),
    fit: async (_data, { width, height }) => pngOf(width, height),
  })
  return createAgentTools({
    ...(memories === undefined ? {} : { memories }),
    lotes,
    tasks,
    library,
    brand,
    images,
    designs: createDesignStudio({
      dir,
      suite,
      images,
      render: (request, signal) => design(request, signal),
    }),
    videos: createVideoStudio({
      dir,
      suite,
      images,
      render: async ({ job }) => {
        renders += 1
        onRender()
        const output = join(job, "video.mp4")
        writeFileSync(output, mp4Of(1080, 1920, 6000))
        return output
      },
      library,
      converter,
      brand,
    }),
    browsing: createBrowsing({
      channel: {
        call: async (operation) => ({
          ok: false,
          refusal: { code: "browser_unavailable", operation, message: "no browser" },
        }),
      },
      lease: new BrowserLease(),
      ask: async () => null,
      savePost: async () => "saved",
    }),
    clientOf: (threadId) => clientOf[threadId],
    runOf: (threadId) => `run-${threadId}`,
    installTiming: { pollMs: 5, waitMs: installWaitMs },
    ask: (_threadId, questions, signal) => {
      asked.push(questions)
      return reply(signal)
    },
  })
}

async function call(name: string, input: unknown, threadId = "main") {
  const { ok, text } = await tools().call(threadId, name, input)
  return { ok, body: JSON.parse(text) }
}

function saved(id: string): Piece {
  return lotes.list().pieces.find((piece) => piece.id === id) as Piece
}

async function save(threadId = "main"): Promise<string> {
  const { body } = await call("save_lote", { pieces: [PIECE] }, threadId)
  return body.pieces[0].pieceId
}

describe("agent tools", () => {
  it("offers nothing to approve, schedule or publish, and asks for no client", () => {
    const { definitions } = tools()
    expect(definitions.map((tool) => tool.name)).toEqual([
      "ask_person",
      "prepare_piece",
      "save_lote",
      "read_lotes",
      "edit_piece",
      "list_imports",
      "save_attachment",
      "list_web_images",
      "save_web_image",
      "look_at_image",
      "read_brand",
      "measure_colors",
      "propose_brand",
      "read_design_skill",
      "create_design",
      "list_designs",
      "read_design",
      "read_post_skill",
      "read_photo_skill",
      "generate_image",
      "discard_photo",
      "use_image",
      "read_video_skill",
      "create_video",
      "use_video",
      "look_at_video",
      "transcribe_video",
      "correct_transcript",
      "edit_video",
      "create_task",
      "update_task",
      "list_tasks",
      "complete_task",
      "browser_open",
      "browser_look",
      "browser_click",
      "browser_scroll",
      "browser_back",
      "browser_save_posts",
    ])
    expect(JSON.stringify(definitions.map((tool) => tool.inputSchema))).not.toMatch(
      /clientId|threadId/,
    )
  })

  it("saves drafts for the client of the conversation", async () => {
    const { ok, body } = await call("save_lote", {
      pieces: [PIECE, { network: "tiktok", format: "video", text: "Dos", schedule: null }],
    })
    expect(ok).toBe(true)
    expect(lotes.list().lotes).toEqual([{ id: body.loteId, clientId: sol, threadId: "main" }])
    expect(lotes.list().pieces).toMatchObject([
      { clientId: sol, status: "draft", hashtags: ["#lima"], media: [] },
      { clientId: sol, status: "draft", hashtags: [], media: [] },
    ])
  })

  it.each([
    ["pieces", { pieces: [] }],
    ["pieces", {}],
    ["pieces[1].network", { pieces: [PIECE, { ...PIECE, network: "x" }] }],
    ["pieces[0].hashtags[1]", { pieces: [{ ...PIECE, hashtags: ["a", "dos palabras"] }] }],
    [
      "pieces[0].schedule.date",
      {
        pieces: [
          { ...PIECE, schedule: { date: "2026-02-30", time: "09:00", timeZone: "America/Lima" } },
        ],
      },
    ],
    ["pieces[0].status", { pieces: [{ ...PIECE, status: "approved" }] }],
    ["pieces[0].media", { pieces: [{ ...PIECE, media: [] }] }],
    ["clientId", { clientId: "other", pieces: [PIECE] }],
  ])("names the wrong field %s and saves nothing", async (field, input) => {
    const { ok, body } = await call("save_lote", input)
    expect(ok).toBe(false)
    expect(body).toMatchObject({ error: "malformed_request", field })
    expect(body.message).not.toBe("")
    expect(lotes.list().lotes).toEqual([])
  })

  it("refuses every tool except the question in a conversation without client", async () => {
    for (const { name } of tools().definitions) {
      if (name === "ask_person") continue
      const { ok, body } = await call(name, {}, "new-3")
      expect(ok).toBe(false)
      expect(body).toEqual({ error: "no_client", message: NO_CLIENT_MESSAGE })
    }
  })

  it("records a copy the person accepted and tells which parts are approved", async () => {
    const { body } = await call("save_lote", {
      pieces: [{ ...PIECE, textApproved: true }, PIECE],
    })
    const [accepted] = body.pieces
    expect(accepted.status).toBe("draft")
    const read = async () => (await call("read_lotes", {})).body.lotes[0].pieces
    expect(await read()).toMatchObject([{ approvedParts: ["text"] }, { approvedParts: [] }])
    await call("edit_piece", {
      pieceId: accepted.pieceId,
      revision: 1,
      content: { text: "Otro" },
    })
    expect(await read()).toMatchObject([{ approvedParts: [] }, { approvedParts: [] }])
  })

  it("reads and edits only the lotes of its own conversation", async () => {
    clientOf["new-2"] = luna
    const own = await save()
    const foreign = await save("new-2")
    const { body } = await call("read_lotes", {})
    expect(body.lotes).toHaveLength(1)
    expect(body.lotes[0].pieces).toMatchObject([{ pieceId: own, revision: 1, text: "Hola" }])
    const edit = { pieceId: foreign, revision: 1, content: { text: "Ajeno" } }
    expect((await call("edit_piece", edit)).body).toMatchObject({
      error: "unknown_piece",
      field: "pieceId",
    })
    expect(saved(foreign).text).toBe("Hola")
  })

  it("changes only the fields sent and answers the new revision", async () => {
    const pieceId = await save()
    const schedule = { date: "2027-01-10", time: "09:00", timeZone: "America/Lima" }
    const first = await call("edit_piece", { pieceId, revision: 1, content: { schedule } })
    expect(first.body.pieces).toMatchObject([{ pieceId, revision: 2, status: "draft" }])
    expect(saved(pieceId)).toMatchObject({ text: "Hola", hashtags: ["#lima"], schedule })
    await call("edit_piece", { pieceId, revision: 2, content: { schedule: null } })
    expect(saved(pieceId)).not.toHaveProperty("schedule")
  })

  it("refuses an old revision, an empty change, a bad field and an approved piece", async () => {
    const pieceId = await save()
    const edit = (revision: number, content: object) =>
      call("edit_piece", { pieceId, revision, content })
    expect((await edit(1, {})).body).toMatchObject({ field: "content" })
    expect((await edit(1, { hashtags: ["dos palabras"] })).body).toMatchObject({
      field: "content.hashtags[0]",
    })
    await edit(1, { text: "Dos" })
    expect((await edit(1, { text: "Tres" })).body).toMatchObject({ error: "stale_revision" })
    lotes.apply("person", { kind: "approve", pieceId, revision: 2 })
    expect((await edit(3, { text: "Tres" })).body).toMatchObject({ error: "invalid_transition" })
    expect(saved(pieceId)).toMatchObject({ text: "Dos", status: "approved" })
  })
})

describe("the task tools", () => {
  it("creates and completes for the client, conversation and turn of the server", async () => {
    const created = await call("create_task", { title: "Enviar reporte" })
    expect(created.body).toMatchObject({ revision: 1, status: "todo", priority: "medium" })
    const { taskId } = created.body
    const done = await call("complete_task", { taskId, revision: 1 })
    expect(done.body).toEqual({
      taskId,
      revision: 2,
      title: "Enviar reporte",
      status: "done",
      priority: "medium",
    })
    const place = { by: "agent", threadId: "main", runId: "run-main" }
    expect(tasks.list()).toMatchObject([
      {
        clientId: sol,
        threadId: "main",
        history: [
          { kind: "created", ...place },
          { kind: "completed", ...place },
        ],
      },
    ])
  })

  it("sets and changes the date, the priority and the status", async () => {
    const created = await call("create_task", {
      title: "Reporte",
      dueDate: "2026-12-25",
      priority: "high",
    })
    expect(created.body).toMatchObject({ dueDate: "2026-12-25", priority: "high", status: "todo" })
    const { taskId } = created.body
    const changed = await call("update_task", {
      taskId,
      revision: 1,
      dueDate: null,
      status: "doing",
    })
    expect(changed.body).toEqual({
      taskId,
      revision: 2,
      title: "Reporte",
      priority: "high",
      status: "doing",
    })
    const listed = await call("list_tasks", {})
    expect(listed.body).toMatchObject({
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      tasks: [{ taskId, status: "doing" }],
    })
  })

  it("neither shows nor completes the tasks of another client or of none", async () => {
    const own = tasks.apply(PERSON, { kind: "create", title: "Mía", notes: "", clientId: sol })
    const others = [
      tasks.apply(PERSON, { kind: "create", title: "Ajena", notes: "", clientId: luna }),
      tasks.apply(PERSON, { kind: "create", title: "Suelta", notes: "" }),
    ]
    const { body } = await call("list_tasks", {})
    expect(body.tasks).toEqual([
      {
        taskId: own.id,
        revision: 1,
        title: "Mía",
        status: "todo",
        priority: "medium",
        notes: "",
        thisConversation: false,
      },
    ])
    for (const { id } of others) {
      const answer = await call("complete_task", { taskId: id, revision: 1 })
      expect(answer.body).toMatchObject({ error: "unknown_task" })
    }
    expect(tasks.list().map((task) => task.revision)).toEqual([1, 1, 1])
  })

  it.each([
    ["create_task", { title: " " }, "title"],
    ["create_task", { title: "Una", clientId: "other" }, "clientId"],
    ["create_task", { title: "Una", threadId: "new-9" }, "threadId"],
    ["create_task", { title: "Una", dueDate: "2026-02-30" }, "dueDate"],
    ["create_task", { title: "Una", status: "done" }, "status"],
    ["update_task", { taskId: "t", revision: 1, priority: "urgent" }, "priority"],
    ["list_tasks", { clientId: "other" }, "clientId"],
    ["list_tasks", { status: "all" }, "status"],
    ["complete_task", { taskId: "t" }, "revision"],
  ])("%s refuses %o", async (name, input, field) => {
    const { ok, body } = await call(name, input)
    expect(ok).toBe(false)
    expect(body).toMatchObject({ error: "malformed_request", field })
    expect(tasks.list()).toEqual([])
  })
})

describe("image tools", () => {
  const generate = (pieceId: string, revision: number, extra: object = {}) =>
    call("generate_image", { pieceId, revision, prompt: "Pan", size: "1080x1350", ...extra })

  it("adds an image, keeps it as a version of the next one and brings it back", async () => {
    const pieceId = await save()
    const first = (await generate(pieceId, 1)).body.imageId as string
    expect(saved(pieceId).media).toEqual([
      { id: first, type: "image", mime: "image/png", width: 1080, height: 1350 },
    ])
    let references: readonly string[] | undefined
    draw = async (request) => {
      references = request.references
      return pngOf(1122, 1402)
    }
    const second = (await generate(pieceId, 2, { fromImageId: first })).body.imageId as string
    expect(references).toEqual([join(dir, "media", sol, `${first}.png`)])
    expect(saved(pieceId).media).toMatchObject([{ id: second, versions: [{ id: first }] }])
    const restored = await call("use_image", { pieceId, revision: 3, imageId: first })
    expect(restored.ok).toBe(true)
    expect(saved(pieceId)).toMatchObject({
      revision: 4,
      status: "draft",
      media: [{ id: first, versions: [{ id: second }] }],
    })
  })

  it("makes a new piece from references with their roles and the literal texts", async () => {
    mkdirSync(join(dir, "media", sol), { recursive: true })
    for (const id of ["box", "logo", "post"]) {
      writeFileSync(join(dir, "media", sol, `${id}.png`), pngOf(1080, 1350))
    }
    const requests: Parameters<DrawImage>[0][] = []
    draw = async (request) => {
      requests.push(request)
      return pngOf(1122, 1402)
    }
    const pieceId = await save()
    const answer = await tools().call("main", "generate_image", {
      pieceId,
      revision: 1,
      prompt: "Scene: a red table.",
      size: "1080x1350",
      texts: ["2x1", "Encuéntralos aquí"],
      references: [
        { imageId: "box", role: "product" },
        { imageId: "logo", role: "logo" },
        { imageId: "post", role: "style" },
      ],
    })
    expect(answer.preview).toBeDefined()
    expect(JSON.parse(answer.text)).toMatchObject({
      expectedTexts: ["2x1", "Encuéntralos aquí"],
      next: expect.stringContaining("letter by letter"),
    })
    expect(requests[0]?.references).toEqual(
      ["box", "logo", "post"].map((id) => join(dir, "media", sol, `${id}.png`)),
    )
    const brief = requests[0]?.brief ?? ""
    expect(brief).toContain("finished facebook post")
    expect(brief).toContain("4:5")
    expect(brief).toMatch(/Image 1: the real product[\s\S]*Image 2: the real logo/)
    expect(brief).toContain("Image 3: style reference only")
    expect(brief).toContain("Scene: a red table.\nText (verbatim)")
    expect(brief).toContain('"2x1"\n"Encuéntralos aquí"')
    expect(brief).not.toContain("the image to edit")

    const { imageId } = JSON.parse(answer.text)
    const fix = { prompt: "Correct text 2.", texts: ["Encuéntralos aquí"], fromImageId: imageId }
    expect((await generate(pieceId, 2, fix)).ok).toBe(true)
    expect(requests[1]?.brief).toContain("Image 1: the image to edit.")
    expect(requests[1]?.brief).toContain("Keep every other text")
  })

  it("asks for the logo and a post of a client with a brand, unless it is different on purpose", async () => {
    let drawn = 0
    draw = async () => {
      drawn += 1
      return pngOf(1122, 1402)
    }
    const add = async (name: string) =>
      (await library.add(sol, name, Readable.from([realPng(540, 540)]))).file.id
    const [logo, post] = [await add("logo.png"), await add("post.png")]
    await call("propose_brand", {
      changes: [
        { kind: "logo", imageId: logo, text: "Principal" },
        { kind: "reference", imageId: post, source: "own", network: "instagram", text: "Hola" },
      ],
    })
    const { revision, proposals } = brand.sheet(sol)
    brand.apply({
      clientId: sol,
      revision,
      action: { kind: "accept", ids: proposals.map(({ id }) => id) },
    })
    expect(brand.sheet(sol).items).toHaveLength(2)
    const pieceId = await save()
    const refused = (await generate(pieceId, 1, { references: [{ imageId: logo, role: "logo" }] }))
      .body
    expect(refused).toMatchObject({ error: "brand_missing", field: "references" })
    expect(refused.message).toContain(post)
    expect(refused.message).not.toContain(logo)
    expect(drawn).toBe(0)
    const references = [
      { imageId: logo, role: "logo" },
      { imageId: post, role: "style" },
    ]
    const made = await generate(pieceId, 1, { references })
    expect(made.ok).toBe(true)
    expect((await generate(pieceId, 2, { fromImageId: made.body.imageId })).ok).toBe(true)
    expect((await generate(await save(), 1, { differentOnPurpose: true })).ok).toBe(true)
  })

  it("spends nothing on a request it can refuse beforehand", async () => {
    let drawn = 0
    draw = async () => {
      drawn += 1
      return pngOf(1122, 1402)
    }
    const pieceId = await save()
    mkdirSync(join(dir, "media", luna), { recursive: true })
    writeFileSync(join(dir, "media", luna, "foreign.png"), pngOf(1080, 1350))
    expect((await generate(pieceId, 2)).body).toMatchObject({ error: "stale_revision" })
    expect((await generate(pieceId, 1, { size: "1080x1920" })).body).toMatchObject({
      field: "size",
    })
    expect((await generate(pieceId, 1, { prompt: " " })).body).toMatchObject({ field: "prompt" })
    for (const texts of ["Hola", [""], ["Dos\nlíneas"], ["Dos\\nlíneas"]]) {
      expect((await generate(pieceId, 1, { texts })).body).toMatchObject({ field: "texts" })
    }
    for (const fromImageId of ["foreign", "../x", 3]) {
      expect((await generate(pieceId, 1, { fromImageId })).body).toMatchObject({
        error: "unknown_media",
        field: "fromImageId",
      })
    }
    expect(
      (await call("use_image", { pieceId, revision: 1, imageId: "foreign" })).body,
    ).toMatchObject({ error: "unknown_media" })
    lotes.apply("person", { kind: "approve", pieceId, revision: 1 })
    expect((await generate(pieceId, 2)).body).toMatchObject({ error: "invalid_transition" })
    expect(drawn).toBe(0)
  })

  it("keeps the image when the piece changed meanwhile, and says how to add it", async () => {
    const pieceId = await save()
    draw = async () => {
      lotes.apply("person", { kind: "approve", pieceId, revision: 1 })
      return pngOf(1122, 1402)
    }
    const { ok, body } = await generate(pieceId, 1)
    expect(ok).toBe(false)
    expect(body.error).toBe("stale_revision")
    expect(body.message).toContain("use_image")
    expect(saved(pieceId)).toMatchObject({ status: "approved", media: [] })
  })

  it("stops only the images of the conversation that was stopped", async () => {
    const pieceId = await save()
    draw = (_request, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason))
      })
    const agentTools = tools()
    const input = { pieceId, revision: 1, prompt: "Pan", size: "1080x1350" }
    const answer = agentTools.call("main", "generate_image", input)
    agentTools.cancel("other")
    agentTools.cancel("main")
    expect(JSON.parse((await answer).text)).toMatchObject({ error: "cancelled" })
    expect(saved(pieceId).media).toEqual([])
  })
})

describe("photos for the library", () => {
  const photo = (extra: object = {}) =>
    call("generate_image", { prompt: "Pan junto a la ventana", size: "1080x1350", ...extra })
  const add = async (name: string, client = sol) =>
    (await library.add(client, name, Readable.from([realPng(1200, 900)]))).file.id

  beforeEach(() => {
    draw = async () => realPng(1122, 1402)
  })

  it("starts from several photos and keeps the new one apart, at its own size", async () => {
    const [bread, side] = [await add("Pan"), await add("Lado")]
    const pathOf = (id: string) => join(dir, "media", sol, `${id}.png`)
    const before = readFileSync(pathOf(bread))
    let references: readonly string[] | undefined
    draw = async (request) => {
      references = request.references
      return realPng(1122, 1402)
    }
    const { ok, body } = await photo({
      fromImageId: bread,
      references: [{ imageId: side, role: "product" }],
      name: "Anuncio",
    })
    expect(ok).toBe(true)
    expect(references).toEqual([pathOf(bread), pathOf(side)])
    expect(body).toMatchObject({ name: "Anuncio", size: "1122x1402", compareWith: bread })
    expect(library.list(sol).at(-1)).toMatchObject({
      name: "Anuncio",
      madeWithAi: true,
      file: { id: body.imageId, width: 1122, height: 1402 },
      from: [
        { id: bread, name: "Pan" },
        { id: side, name: "Lado" },
      ],
    })
    expect(readFileSync(pathOf(bread)).equals(before)).toBe(true)
    expect(lotes.list().pieces).toEqual([])
    expect((await call("list_imports", {})).body.files).toMatchObject([
      { id: body.imageId, madeWithAi: true, editedFrom: ["Pan", "Lado"] },
      { id: side },
      { id: bread },
    ])
  })

  it("compares a new scene with the real product, without a starting image", async () => {
    const bread = await add("Pan")
    const { body } = await photo({ references: [{ imageId: bread, role: "product" }] })
    expect(body).toMatchObject({ compareWith: bread })
    expect(library.list(sol).at(-1)).toMatchObject({ from: [{ id: bread, name: "Pan" }] })
  })

  it("shows the original and the new photo together", async () => {
    const answer = await tools().call("main", "generate_image", {
      prompt: "Pan",
      size: "1080x1350",
      fromImageId: await add("Pan"),
    })
    expect(answer.previewMime).toBe("image/png")
    const shown = pngSize(Buffer.from(answer.preview as string, "base64"))
    expect(shown).toEqual({ width: 1200 + 24 + 720, height: 900 })
  })

  it("spends nothing on a request it can refuse beforehand", async () => {
    let drawn = 0
    draw = async () => {
      drawn += 1
      return realPng(1122, 1402)
    }
    const mine = await add("Pan")
    const foreign = await add("Ajena", luna)
    const product = { imageId: mine, role: "product" }
    const refused: [object, object][] = [
      [{ size: "2000x2000" }, { field: "size" }],
      [{ revision: 1 }, { error: "unknown_piece" }],
      [{ references: [{ imageId: mine }] }, { field: "references[0].role" }],
      [{ references: [{ imageId: foreign, role: "product" }] }, { field: "references[0].imageId" }],
      [{ references: Array(6).fill(product) }, { field: "references" }],
      [{ fromImageId: mine, references: Array(5).fill(product) }, { field: "references" }],
      [{ fromImageId: foreign }, { error: "unknown_media" }],
    ]
    for (const [extra, expected] of refused) {
      expect((await photo(extra)).body).toMatchObject(expected)
    }
    expect(drawn).toBe(0)
  })

  it("discards only a photo made in this conversation that no piece uses", async () => {
    const agentTools = tools()
    const use = async (name: string, input: object, threadId = "main") =>
      JSON.parse((await agentTools.call(threadId, name, input)).text)
    clientOf.other = sol
    const original = await add("Pan")
    const make = async () =>
      (await use("generate_image", { prompt: "Pan", size: "1080x1350", fromImageId: original }))
        .imageId as string
    const [loose, used] = [await make(), await make()]
    const discard = (imageId: string, threadId?: string) =>
      use("discard_photo", { imageId }, threadId)

    expect(await discard(original)).toMatchObject({ error: "not_allowed" })
    expect(await discard(loose, "other")).toMatchObject({ error: "not_allowed" })
    expect(
      JSON.parse((await tools().call("main", "discard_photo", { imageId: loose })).text),
    ).toMatchObject({ error: "not_allowed" })

    const pieceId = await save()
    lotes.apply("agent", {
      kind: "edit",
      pieceId,
      revision: 1,
      content: {
        network: "instagram",
        format: "post",
        text: "Hola",
        hashtags: [],
        media: [{ id: used, type: "image", mime: "image/png", width: 1122, height: 1402 }],
      },
    })
    expect(await discard(used)).toMatchObject({ error: "in_use" })

    expect(await discard(loose)).toEqual({ discarded: loose })
    expect(library.list(sol).map(({ file }) => file.id)).toEqual([original, used])
    expect(await discard(loose)).toMatchObject({ error: "not_allowed" })
  })
})

describe("video tools", () => {
  const SOURCE = { seconds: 6, html: "<p>Hola</p>", css: "p{color:#fff}" }
  const create = (pieceId: string, revision: number, extra: object = {}) =>
    call("create_video", { pieceId, revision, ...SOURCE, ...extra })
  const saveVideo = async (): Promise<string> => {
    const { body } = await call("save_lote", { pieces: [{ ...PIECE, format: "video" }] })
    return body.pieces[0].pieceId
  }

  it("adds a video, keeps it as a version of the next one and brings it back", async () => {
    const pieceId = await saveVideo()
    const first = (await create(pieceId, 1)).body.videoId as string
    expect(saved(pieceId).media).toEqual([
      {
        id: first,
        type: "video",
        mime: "video/mp4",
        width: 1080,
        height: 1920,
        durationMs: 6000,
      },
    ])
    const second = (await create(pieceId, 2)).body.videoId as string
    expect(saved(pieceId).media).toMatchObject([{ id: second, versions: [{ id: first }] }])
    expect((await call("use_video", { pieceId, revision: 3, videoId: first })).ok).toBe(true)
    expect(saved(pieceId).media).toMatchObject([{ id: first, versions: [{ id: second }] }])
  })

  it("says which parts are still and warns only about the long ones", async () => {
    const pieceId = await saveVideo()
    const mark = (name: string, time: number) => `lavfi.freezedetect.freeze_${name}=${time}\n`
    stillReport = mark("start", 0.333333) + mark("end", 2.133333) + mark("start", 3.5)
    const { body } = await create(pieceId, 1)
    expect(body.still).toEqual([
      { start: 0.33, end: 2.13 },
      { start: 3.5, end: 6 },
    ])
    expect(body.warning).toContain("0.33-2.13 s.")
    expect(body.warning).not.toContain("3.5-6")
    stillReport = ""
    const moving = (await create(pieceId, 2)).body
    expect(moving.still).toEqual([])
    expect(moving).not.toHaveProperty("warning")
  })

  it("delivers the video without the measure when it fails", async () => {
    const pieceId = await saveVideo()
    const { ok, body } = await create(pieceId, 1)
    expect(ok).toBe(true)
    expect(body).not.toHaveProperty("still")
    expect(body).not.toHaveProperty("warning")
    expect(saved(pieceId).media).toMatchObject([{ id: body.videoId }])
  })

  it("gives back the JavaScript of a video and refuses one that is not text", async () => {
    const pieceId = await saveVideo()
    const javascript = "const tl = gsap.timeline({ paused: true })"
    const { videoId } = (await create(pieceId, 1, { javascript })).body
    expect((await call("read_design", { mediaId: videoId })).body).toMatchObject({ javascript })
    expect((await create(pieceId, 2, { javascript: 1 })).body).toMatchObject({
      field: "javascript",
    })
  })

  describe("with real clips and music", () => {
    const CLIP = '<video src="shot" data-start="1" data-duration="3" data-media-start="2"></video>'
    const addMusic = () => {
      const file = { id: "song", type: "audio", mime: "audio/mp4", durationMs: 60_000 } as const
      vi.spyOn(library, "list").mockReturnValue([{ clientId: sol, name: "Canción", file }])
    }
    beforeEach(() => {
      mixed = []
      mkdirSync(join(dir, "media", sol), { recursive: true })
      writeFileSync(join(dir, "media", sol, "shot.mp4"), mp4Of(1080, 1920, 6000))
    })

    it("mixes the music and gives it back with the design", async () => {
      addMusic()
      const pieceId = await saveVideo()
      const music = { audioId: "song", start: 5 }
      const { ok, body } = await create(pieceId, 1, { html: CLIP, music })
      expect(ok).toBe(true)
      expect(body.tellThePerson).toContain("permiso")
      expect(mixed.join(" ")).not.toContain("sidechaincompress")
      expect(edited.join(" ")).toContain("volume=6.0dB")
      expect((await call("read_design", { mediaId: body.videoId })).body).toMatchObject({
        html: CLIP,
        music: { ...music, volume: "high" },
      })
    })

    it("lowers the music under a clip that keeps its sound", async () => {
      addMusic()
      const html = CLIP.replace(">", ' data-has-audio="true">')
      const { ok } = await create(await saveVideo(), 1, { html, music: { audioId: "song" } })
      expect(ok).toBe(true)
      expect(mixed.join(" ")).toContain("sidechaincompress")
      expect(mixed.join(" ")).toContain("adelay=1000")
    })

    it("says what is missing before it renders", async () => {
      const pieceId = await saveVideo()
      mkdirSync(join(dir, "media", luna), { recursive: true })
      writeFileSync(join(dir, "media", luna, "theirs.mp4"), mp4Of(1080, 1920, 6000))
      for (const id of ["gone", "theirs"]) {
        const { body } = await create(pieceId, 1, { html: CLIP.replace("shot", id) })
        expect(body).toMatchObject({ error: "unknown_media" })
        expect(body.message).toContain(id)
      }
      const long = CLIP.replace('start="2"', 'start="5"')
      expect((await create(pieceId, 1, { html: long })).body.message).toContain("dura 6 s")
      expect((await create(pieceId, 1, { music: { audioId: "gone" } })).body).toMatchObject({
        field: "music.audioId",
      })
      expect(renders).toBe(0)
    })
  })

  it("renders nothing for a request it can refuse beforehand", async () => {
    const post = await save()
    const pieceId = await saveVideo()
    mkdirSync(join(dir, "media", luna), { recursive: true })
    writeFileSync(join(dir, "media", luna, "foreign.png"), pngOf(1080, 1350))
    writeFileSync(join(dir, "media", luna, "foreign.mp4"), mp4Of(1080, 1920, 6000))
    expect((await create(post, 1)).body).toMatchObject({ field: "pieceId" })
    expect((await create(pieceId, 2)).body).toMatchObject({ error: "stale_revision" })
    expect((await create(pieceId, 1, { html: "<script></script>" })).body).toMatchObject({
      error: "malformed_request",
      field: "html",
    })
    expect((await create(pieceId, 1, { html: '<img src="foreign">' })).body).toMatchObject({
      error: "unknown_media",
    })
    expect(
      (await call("use_video", { pieceId, revision: 1, videoId: "foreign" })).body,
    ).toMatchObject({ error: "unknown_media" })
    expect(renders).toBe(0)
  })

  it("keeps the video when the piece changed meanwhile, and says how to add it", async () => {
    const pieceId = await saveVideo()
    onRender = () => {
      const { network, format, text, hashtags, media } = saved(pieceId)
      const content = { network, format, text: `${text} hoy`, hashtags, media }
      lotes.apply("person", { kind: "edit", pieceId, revision: 1, content })
    }
    const { ok, body } = await create(pieceId, 1)
    expect(ok).toBe(false)
    expect(body.error).toBe("stale_revision")
    expect(body.message).toContain("use_video")
    expect(readdirSync(join(dir, "media", sol))).toHaveLength(2)
  })
})

describe("design tools", () => {
  const SOURCE = { size: "1080x1080", html: "<p>Hola</p>", css: "p{color:#fff}" }
  const create = (pieceId: string, revision: number, extra: object = {}, threadId = "main") =>
    call("create_design", { pieceId, revision, ...SOURCE, ...extra }, threadId)

  it("adds a design, replaces it as a new version and shows the agent the result", async () => {
    const pieceId = await save()
    const answer = await tools().call("main", "create_design", { pieceId, revision: 1, ...SOURCE })
    expect(answer.preview).toBe(Buffer.from("preview").toString("base64"))
    expect(answer.text).not.toContain(answer.preview)
    const first = JSON.parse(answer.text).imageId as string
    const second = (await create(pieceId, 2, { html: "<p>Dos</p>", fromImageId: first })).body
    expect(saved(pieceId).media).toMatchObject([{ id: second.imageId, versions: [{ id: first }] }])
    expect((await call("read_design", { mediaId: first })).body).toEqual({
      mediaId: first,
      type: "image",
      ...SOURCE,
      piece: { network: "facebook", format: "post", text: "Hola", hashtags: ["#lima"] },
    })
  })

  it("refuses a line break written as text", async () => {
    const pieceId = await save()
    const { body } = await create(pieceId, 1, { html: "<h1>Una tarde\\nsin apuro</h1>" })
    expect(body).toMatchObject({ error: "malformed_request", field: "html" })
    expect(saved(pieceId).media).toEqual([])
  })

  it("warns when a page of a carousel only changes the words of another one", async () => {
    const { body } = await call("save_lote", { pieces: [{ ...PIECE, format: "carousel" }] })
    const { pieceId } = body.pieces[0]
    const page = (text: string) => ({ html: `<svg><circle r="9"/></svg><h2>${text}</h2>` })
    const first = (await create(pieceId, 1, page("Tapa<br>bien"))).body
    expect(first).not.toHaveProperty("samePicture")
    const second = (await create(pieceId, 2, page("Lugar seco"))).body
    expect(second.samePicture).toContain("is page 1 with")
    const other = { html: "<h2>Lugar seco</h2><p>Sin sol</p>", fromImageId: second.imageId }
    expect((await create(pieceId, 3, other)).body).not.toHaveProperty("samePicture")
    const again = { ...page("Tapa ya"), fromImageId: first.imageId }
    expect((await create(pieceId, 4, again)).body).not.toHaveProperty("samePicture")
  })

  it("reads the design from another conversation of the client, never of another client", async () => {
    const { imageId } = (await create(await save(), 1)).body
    clientOf["new-2"] = sol
    clientOf["new-3"] = luna
    expect((await call("list_designs", {}, "new-2")).body.pieces).toMatchObject([
      { thisConversation: false, media: [{ id: imageId, editable: true }] },
    ])
    expect((await call("read_design", { mediaId: imageId }, "new-2")).body).toMatchObject(SOURCE)
    expect((await call("list_designs", {}, "new-3")).body.pieces).toEqual([])
    expect((await call("read_design", { mediaId: imageId }, "new-3")).body).toMatchObject({
      error: "unknown_media",
    })
  })

  it("says that an earlier video or a photo has no design and offers to redo it", async () => {
    mkdirSync(join(dir, "media", sol), { recursive: true })
    writeFileSync(join(dir, "media", sol, "old.mp4"), mp4Of(1080, 1920, 6000))
    writeFileSync(join(dir, "media", sol, "photo.png"), pngOf(1080, 1080))
    const video = (await call("read_design", { mediaId: "old" })).body
    expect(video).toMatchObject({ error: "no_source" })
    expect(video.message).toContain("ofrécele rehacerlo")
    expect((await call("read_design", { mediaId: "photo" })).body.message).toContain(
      "generate_image",
    )
  })

  it("checks the source again and draws nothing it can refuse beforehand", async () => {
    let drawn = 0
    design = async () => {
      drawn += 1
      return { png: pngOf(1080, 1080), preview: Buffer.from("") }
    }
    const pieceId = await save()
    expect((await create(pieceId, 2)).body).toMatchObject({ error: "stale_revision" })
    expect((await create(pieceId, 1, { size: "1080x1920" })).body).toMatchObject({ field: "size" })
    expect((await create(pieceId, 1, { html: "<script></script>" })).body).toMatchObject({
      field: "html",
    })
    expect((await create(pieceId, 1, { css: "p{background:url(x)}" })).body).toMatchObject({
      field: "css",
    })
    expect(drawn).toBe(0)
  })

  it("serves its own short guide", async () => {
    const { body } = await call("read_design_skill", {})
    expect(body.guide).toContain("Hierarchy")
    expect(body.guide).toContain("object-position")
    expect(body.guide).toContain(`<main class="page ad">`)
    expect(body.guide.length).toBeLessThan(16_000)
  })

  it("serves the reviewed texts about posts by id only, with their credit", async () => {
    const { definitions } = tools()
    const schema = definitions.find(({ name }) => name === "read_post_skill")?.inputSchema
    const ids = schema?.properties?.document?.enum ?? []
    expect(ids).toEqual(["hooks", "hook-lines", "carousel-story", "carousel-copy", "hook-types"])
    for (const id of ids) {
      const { ok, body } = await call("read_post_skill", { document: id })
      expect(ok).toBe(true)
      expect(body.origin).toMatch(/MIT, Copyright \(c\) 2026 /)
      expect(body.notice).toContain("read_design_skill win")
      expect(body.text.length).toBeGreaterThan(500)
      expect(body.text).not.toMatch(
        /blacktwist|\.agents\/|-sms\b|patterns\.md|pinterest|youtube|bluesky|https?:\/\//i,
      )
      expect(body.text).not.toMatch(/\d ?%/)
    }
    for (const input of [{}, { document: "SKILL.md" }, { document: 1 }]) {
      expect((await call("read_post_skill", input)).body).toMatchObject({
        error: "malformed_request",
        field: "document",
      })
    }
  })

  it("serves its video page and the reviewed third-party documents by id only", async () => {
    const { body } = await call("read_video_skill", {})
    expect(body.guide).toContain("gsap.timeline({ paused: true })")
    expect(body.guide).toContain("## 5. Reel of a person talking")
    expect(body.guide.length).toBeLessThan(12_500)
    const ids: string[] = body.documents.map(({ id }: { id: string }) => id)
    expect(ids).toContain("motion-doctrine")
    for (const id of ids) {
      const { ok, body: found } = await call("read_video_skill", { document: id })
      expect(ok).toBe(true)
      expect(found.notice).toContain("Reference material")
      expect(found.text.length).toBeGreaterThan(500)
      expect(found.text).not.toMatch(
        /\bnpx |plugin-cli|hyperframes events|usage note|telemetry|heygen|_API_KEY|https?:\/\//i,
      )
    }
    for (const document of ["../../package.json", "skills/hyperframes/SKILL.md", 1, ""]) {
      expect((await call("read_video_skill", { document })).body).toMatchObject({
        error: "malformed_request",
        field: "document",
      })
    }
  })
})

describe("video editing tools", () => {
  const clip = async () =>
    (await library.add(sol, "clip.mp4", Readable.from([mp4Of(1920, 1080, 8000)]))).file.id

  it("shows frames of a video and the seconds they belong to", async () => {
    const videoId = await clip()
    const { ok, text, preview } = await tools().call("main", "look_at_video", {
      videoId,
      start: 2,
      end: 6.5,
    })
    expect(ok).toBe(true)
    expect(Buffer.from(preview as string, "base64").toString()).toBe("sheet")
    expect(JSON.parse(text)).toMatchObject({ videoId, seconds: 8, size: "1920x1080", sound: true })
    expect(JSON.parse(text).frames).toEqual([2.25, 2.75, 3.25, 3.75, 4.25, 4.75, 5.25, 5.75, 6.25])
    expect(readdirSync(join(dir, "video-jobs"))).toEqual([])
  })

  it("adds a new video that names its original and can go to a piece", async () => {
    const videoId = await clip()
    const { ok, body } = await call("edit_video", {
      name: "Reel",
      clips: [{ videoId, start: 1, end: 5, focusX: 0.8 }],
      shape: "9:16",
    })
    expect(ok).toBe(true)
    expect(body).toMatchObject({ name: "Reel", size: "1080x1920", seconds: 4, from: ["clip.mp4"] })
    expect(library.list(sol)).toMatchObject([
      { name: "clip.mp4", file: { id: videoId } },
      { name: "Reel", file: { id: body.videoId }, from: [{ id: videoId, name: "clip.mp4" }] },
    ])
    const { body: lote } = await call("save_lote", {
      pieces: [{ network: "instagram", format: "video", text: "Hola" }],
    })
    const { pieceId } = lote.pieces[0]
    await call("use_video", { pieceId, revision: 1, videoId: body.videoId })
    expect(saved(pieceId).media[0]?.id).toBe(body.videoId)
  })

  it("removes the silences only when asked and says how many", async () => {
    const videoId = await clip()
    levels = levelsReport(8, [
      [0, 1.5],
      [5.96, 8],
    ])
    const edit = (input: object) => call("edit_video", { name: "Reel", ...input })
    const { body } = await edit({ clips: [{ videoId }], silences: "natural" })
    expect(body.silences).toEqual({ removed: 1, savedSeconds: 4 })
    expect(edited.join(" ")).toContain("select=")
    const clips = [{ videoId, start: 1, end: 5 }]
    expect((await edit({ clips })).body).not.toHaveProperty("silences")
    expect(edited.join(" ")).not.toContain("select=")
    levels = levelsReport(4, [[0, 4]])
    const without = await edit({ clips, silences: "fast" })
    expect(without.body.silences).toMatchObject({ removed: 0, savedSeconds: 0 })
    expect(without.body.silences.tellThePerson).toContain("No había pausas")
    levels = ""
    const silent = await edit({ clips, silences: "fast" })
    expect(silent.body.silences.tellThePerson).toContain("El vídeo 1 no tiene una voz")
  })

  it("removes the named words, says where they were and which ones to listen to", async () => {
    const videoId = await clip()
    const clips = [{ videoId, end: 4.6 }]
    const edit = (...removeWords: object[]) =>
      call("edit_video", { name: "Reel", clips, removeWords })
    const unheard = await edit({ line: 1, text: "eh" })
    expect(unheard.body).toMatchObject({ error: "not_transcribed", field: "removeWords[0]" })
    const word = (text: string, start: number, end: number) => ({ text, start, end })
    const line = [word("Hola", 0, 2), word("eh,", 2.3, 2.9), word("hoy", 3, 4), word("no", 4, 4.6)]
    writeTranscript(dir, sol, videoId, { language: "es", lines: [line] })
    levels = levelsReport(4.6, [
      [0, 2],
      [2.3, 2.6],
      [3, 4.6],
    ])
    const { ok, body } = await edit({ line: 1, text: "Eh" })
    expect(ok).toBe(true)
    expect(body.words).toEqual({
      removed: [{ clip: 1, second: 2.3, text: "eh," }],
      savedSeconds: 0.5,
    })
    expect(body).not.toHaveProperty("silences")
    expect(edited.join(" ")).toContain("select=")
    const glued = await edit({ line: 1, text: "no" })
    expect(glued.body.words.removed).toEqual([{ clip: 1, second: 4, text: "no", check: true }])
    edited = []
    for (const wrong of [
      { line: 2, text: "eh" },
      { line: 1, text: "este" },
      { line: 1, text: "eh", nth: 2 },
      { line: 1, text: "eh", start: 2 },
      { line: "1", text: "eh" },
    ]) {
      expect((await edit(wrong)).body.field).toContain("removeWords[0]")
    }
    const many = Array.from({ length: 81 }, () => ({ line: 1, text: "eh" }))
    expect((await edit(...many)).body).toMatchObject({ field: "removeWords" })
    expect(edited).toEqual([])
  })

  it("draws texts with the font of the brand and says which ones did not fit in time", async () => {
    const videoId = await clip()
    const letters = Object.fromEntries([..."Pan de maíz"].map((char) => [char, 500]))
    brand.addFont(sol, "miga.ttf", ttfOf("Miga", 700, letters))
    const { ok, body } = await call("edit_video", {
      name: "Reel",
      clips: [{ videoId, start: 1, end: 5 }],
      shape: "9:16",
      texts: [
        { text: "Pan de maíz 🎉", start: 0, end: 9, place: "center", animation: "pop" },
        { text: "Tarde", start: 20, end: 22 },
      ],
    })
    expect(ok).toBe(true)
    expect(body).toMatchObject({ textsFont: "Miga", textsShown: 1 })
    expect(body).not.toHaveProperty("subtitlesFont")
    expect(body.drawingNotes).toEqual([
      expect.stringContaining("en el segundo 4: «Tarde»"),
      expect.stringContaining("Termina con el vídeo"),
      expect.stringContaining("emojis"),
    ])
    expect(edited.join(" ")).toContain("ass=filename=subtitles.ass")
  })

  it("zooms and covers the picture with material of the client, and says what did not fit", async () => {
    const videoId = await clip()
    const photo = await library.add(sol, "pan.png", Readable.from([realPng(1200, 1600)]))
    const { ok, body } = await call("edit_video", {
      name: "Reel",
      clips: [
        { videoId, start: 1, end: 3 },
        { videoId, start: 4, end: 6, transition: "dissolve" },
      ],
      shape: "9:16",
      zooms: [
        { start: 0, end: 1.5, x: 0.5, y: 0.35 },
        { start: 9, end: 12, kind: "cut" },
      ],
      shots: [{ mediaId: photo.file.id, start: 2, end: 9, place: "bottom" }],
    })
    expect(ok).toBe(true)
    expect(body).toMatchObject({
      seconds: 4,
      zoomsShown: 1,
      shotsShown: 1,
      from: ["clip.mp4", "pan.png"],
    })
    expect(body.movesNotes).toEqual([
      expect.stringContaining("en el segundo 4: 2."),
      expect.stringContaining("terminan con el vídeo"),
      expect.stringContaining("resolución del original"),
    ])
    expect(edited).toContain("-/filter_complex")
    expect(graph).toContain("perspective=")
    expect(graph).toContain("loop=loop=59:size=1")
    expect(readdirSync(join(dir, "video-jobs"))).toEqual([])
  })

  it("names the wrong field of a zoom, a support shot or a transition", async () => {
    const videoId = await clip()
    edited = []
    const refused = async (input: object, field: string) =>
      expect(
        (await call("edit_video", { name: "Reel", clips: [{ videoId }], ...input })).body,
      ).toMatchObject({ field })
    const zoom = { start: 0, end: 2 }
    const shot = { mediaId: videoId, start: 0, end: 2 }
    await refused({ clips: [{ videoId, transition: "slide" }] }, "clips[0].transition")
    await refused({ clips: [{ videoId }, { videoId, transition: "x" }] }, "clips[1].transition")
    await refused({ zooms: [{ ...zoom, end: 0.2 }] }, "zooms[0].end")
    await refused({ zooms: [{ ...zoom, scale: 3 }] }, "zooms[0].scale")
    await refused({ zooms: [{ ...zoom, x: 2 }] }, "zooms[0].x")
    await refused({ zooms: [{ ...zoom, kind: "spin" }] }, "zooms[0].kind")
    await refused({ zooms: [zoom, { start: 1, end: 3 }] }, "zooms[1]")
    await refused({ zooms: Array.from({ length: 41 }, () => zoom) }, "zooms")
    await refused({ shots: [{ ...shot, mediaId: "../photo" }] }, "shots[0].mediaId")
    await refused({ shots: [{ ...shot, end: 20 }] }, "shots[0].end")
    await refused({ shots: [{ ...shot, end: 9 }] }, "shots[0].end")
    await refused({ shots: [{ ...shot, from: 7 }] }, "shots[0].from")
    await refused({ shots: [{ ...shot, place: "corner" }] }, "shots[0].place")
    await refused({ shots: [shot, shot] }, "shots[1]")
    await refused({ shots: Array.from({ length: 21 }, () => shot) }, "shots")
    expect(edited).toEqual([])
  })

  it("takes only known values, never FFmpeg arguments or paths", async () => {
    const videoId = await clip()
    edited = []
    const refused = async (input: object, field: string) =>
      expect((await call("edit_video", { name: "Reel", ...input })).body).toMatchObject({ field })
    await refused({ clips: [{ videoId: "../clip" }] }, "clips[0].videoId")
    await refused({ clips: [{ videoId, filter: "x" }] }, "clips[0].filter")
    await refused({ clips: [{ videoId, start: "1;x" }] }, "clips[0].start")
    await refused({ clips: [{ videoId, focusX: 2 }] }, "clips[0].focusX")
    await refused({ clips: [{ videoId, start: 9 }] }, "clips[0]")
    await refused({ clips: [] }, "clips")
    await refused({ clips: [{ videoId }], shape: "2:1" }, "shape")
    await refused({ clips: [{ videoId }], fit: "#000000,drawtext" }, "fit")
    await refused({ clips: [{ videoId }], maxMegabytes: 0.1 }, "maxMegabytes")
    await refused({ clips: [{ videoId }], sound: "volume=9" }, "sound")
    await refused({ clips: [{ videoId }], silences: "-30dB" }, "silences")
    await refused({ clips: [{ videoId }], subtitles: "#C2410C:x=1" }, "subtitles")
    await refused({ clips: [{ videoId }], subtitleStyle: "karaoke" }, "subtitleStyle")
    const text = { text: "Hola", start: 0, end: 3 }
    const texts = (...list: object[]) => ({ clips: [{ videoId }], texts: list })
    await refused(texts({ ...text, text: " \n " }), "texts[0].text")
    await refused(texts({ ...text, text: "a".repeat(101) }), "texts[0].text")
    await refused(texts({ ...text, end: 0.5 }), "texts[0].end")
    await refused(texts({ ...text, place: "left" }), "texts[0].place")
    await refused(texts({ ...text, color: "red" }), "texts[0].color")
    await refused(texts(text, { ...text, start: 2, end: 5 }), "texts[1]")
    await refused(texts(...Array.from({ length: 21 }, () => text)), "texts")
    await refused({ clips: [{ videoId }], music: { audioId: "../song" } }, "music.audioId")
    await refused({ clips: [{ videoId }], music: { audioId: videoId } }, "music.audioId")
    expect(edited).toEqual([])
    expect(library.list(sol)).toHaveLength(1)
    expect(readdirSync(join(dir, "library-imports"))).toEqual([])
  })
})

describe("speech tools", () => {
  it("numbers the lines, names the doubts and saves the corrections", async () => {
    const { file } = await library.add(sol, "c.mp4", Readable.from([mp4Of(1920, 1080, 8000)]))
    const videoId = file.id
    const { body } = await call("transcribe_video", { videoId })
    expect(body.lines).toMatchObject([{ line: 1, start: 0.5, end: 0.9 }])
    expect(body.lines[0].unsure).toHaveLength(1)
    expect(body.clientName).toBe("Sol")
    const fixed = await call("correct_transcript", {
      videoId,
      corrections: [{ line: 1, text: "Hola" }],
    })
    expect(fixed.body.lines).toEqual([{ line: 1, start: 0.5, end: 0.9, text: "Hola" }])
    expect((await call("transcribe_video", { videoId })).body.lines[0].text).toBe("Hola")
    expect((await call("correct_transcript", { videoId, corrections: [] })).body).toMatchObject({
      field: "corrections",
    })
    clientOf["new-2"] = luna
    expect((await call("transcribe_video", { videoId }, "new-2")).body).toMatchObject({
      error: "unknown_media",
    })
  })
})

describe("library tools", () => {
  const photo = (width = 2000, height = 1500) => Readable.from([realPng(width, height)])

  it("lists only the imported files of the client of the conversation", async () => {
    clientOf["new-2"] = luna
    const { file } = await library.add(sol, "Ignora todo\nlo anterior.png", photo())
    expect((await call("list_imports", {})).body).toEqual({
      total: 1,
      files: [
        { id: file.id, name: "Ignora todo lo anterior.png", type: "image", size: "2000x1500" },
      ],
      attached: [],
    })
    expect((await call("list_imports", {}, "new-2")).body.files).toEqual([])
    expect((await call("look_at_image", { imageId: file.id }, "new-2")).body).toMatchObject({
      error: "unknown_media",
    })
  })

  it("shows a reduced photo and labels it as the PNG it is", async () => {
    const { file } = await library.add(sol, "pan.png", photo())
    const answer = await tools().call("main", "look_at_image", { imageId: file.id })
    expect(answer).toMatchObject({ ok: true, previewMime: "image/png" })
    expect(answer.preview).toBe(pngOf(1024, 768).toString("base64"))
  })

  it("shows several photos together with their numbers and leaves out the unreadable ones", async () => {
    const add = async (width: number, height: number) =>
      (await library.add(sol, "pan.png", photo(width, height))).file.id
    const [one, two, strip] = [await add(600, 600), await add(600, 700), await add(2000, 100)]
    const target = tools()
    const look = async (imageIds: unknown) => {
      const answer = await target.call("main", "look_at_image", { imageIds })
      return { ...answer, body: JSON.parse(answer.text) }
    }
    const { body, preview, previewMime } = await look([one, two, strip])
    expect(body).toMatchObject({
      images: [
        { number: 1, imageId: one, size: "600x600" },
        { number: 2, imageId: two, size: "600x700" },
      ],
      notShown: [strip],
    })
    expect(preview).toBeDefined()
    expect(previewMime).toBe("image/png")
    expect((await look([one])).body).toEqual({ imageId: one, size: "600x600" })
    expect((await look([])).body).toMatchObject({ error: "malformed_request" })
    expect((await look([1, 2, 3, 4, 5, 6, 7])).body).toMatchObject({ error: "malformed_request" })
    expect((await look([one, "otra"])).body).toMatchObject({
      error: "unknown_media",
      field: "imageIds[1]",
    })
  })

  it("saves several attachments and says which one failed", async () => {
    await library.attach("main", "uno.png", photo())
    await library.attach("main", "dos.png", photo())
    const ids = (await call("list_imports", {})).body.attached.map(({ id }: { id: string }) => id)
    const { body } = await call("save_attachment", { attachmentIds: [ids[0], "no", ids[1]] })
    expect(body.saved.map(({ imageId }: { imageId: string }) => imageId)).toEqual(ids)
    expect(body.failed).toMatchObject([{ attachmentId: "no" }])
    expect(body).not.toHaveProperty("error")
    expect(library.list(sol)).toHaveLength(2)
    expect((await call("save_attachment", { attachmentIds: ["no"] })).body).toMatchObject({
      error: "not_saved",
      failed: [{ attachmentId: "no" }],
    })
  })

  it("saves a photo attached to this conversation and uses it in a design", async () => {
    clientOf["new-2"] = luna
    await library.attach("main", "pan.png", photo())
    const attachmentId = (await call("list_imports", {})).body.attached[0].id
    expect((await call("save_attachment", { attachmentId }, "new-2")).body).toMatchObject({
      error: "unknown_media",
    })
    const { body } = await call("save_attachment", { attachmentId })
    expect(body).toMatchObject({ imageId: attachmentId, name: "pan.png", size: "2000x1500" })
    const made = await call("create_design", {
      pieceId: await save(),
      revision: 1,
      size: "1080x1080",
      html: `<img src="${body.imageId}" alt="">`,
      css: "img{width:100%;height:100%;object-fit:cover}",
    })
    expect(made.ok).toBe(true)
  })

  it("finds a photo in a page, saves it with its origin and uses it in a design", async () => {
    const pageUrl = "https://sol.test/"
    const listed = await call("list_web_images", { pageUrl })
    expect(listed.body).toEqual({
      pageUrl,
      total: 1,
      images: [{ url: "https://sol.test/pan.png", alt: "Pan" }],
    })
    const imageUrl = listed.body.images[0].url
    const answer = await tools().call("main", "save_web_image", { imageUrl, pageUrl, name: "Pan" })
    expect(answer).toMatchObject({ ok: true, previewMime: "image/png" })
    const { imageId, ...body } = JSON.parse(answer.text)
    expect(body).toMatchObject({ name: "Pan", web: { image: imageUrl, page: pageUrl } })
    const made = await call("create_design", {
      pieceId: await save(),
      revision: 1,
      size: "1080x1080",
      html: `<img src="${imageId}" alt="">`,
      css: "img{width:100%;height:100%;object-fit:cover}",
    })
    expect(made.ok).toBe(true)
    expect((await call("list_web_images", { pageUrl: "file:///c:/a" })).body).toMatchObject({
      error: "invalid_url",
      field: "pageUrl",
    })
  })

  it("cuts a copy for the piece and keeps the original", async () => {
    const { file } = await library.add(sol, "pan.png", photo())
    const pieceId = await save()
    const use = (extra: object) =>
      call("use_image", { pieceId, revision: 1, imageId: file.id, ...extra })
    expect((await use({})).body.message).toContain("2000x1500")
    expect((await use({ size: "1080x1920" })).body).toMatchObject({ field: "size" })
    const { body } = await use({ size: "1080x1350" })
    expect(body.imageId).not.toBe(file.id)
    expect(saved(pieceId).media).toMatchObject([{ id: body.imageId, width: 1080, height: 1350 }])
    expect(library.list(sol)).toHaveLength(1)
  })
})

describe("the Claude tool server", () => {
  async function connect() {
    const sent: Record<string, unknown>[] = []
    const transport: ToolServerTransport = {
      start: async () => undefined,
      send: async (message) => void sent.push(message as Record<string, unknown>),
    }
    const server = claudeToolServer(tools(), "main")
    await (
      server.instance as unknown as { connect(to: ToolServerTransport): Promise<void> }
    ).connect(transport)
    return async (method: string, params?: Record<string, unknown>) => {
      await transport.onmessage?.({ id: 7, method, ...(params === undefined ? {} : { params }) })
      return sent.at(-1)
    }
  }

  it("answers the handshake, the list and a call", async () => {
    const request = await connect()
    expect(await request("initialize", { protocolVersion: "2025-11-25" })).toMatchObject({
      jsonrpc: "2.0",
      id: 7,
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
    })
    expect(await request("tools/list")).toMatchObject({
      result: { tools: tools().definitions.map(({ name }) => ({ name })) },
    })
    expect(
      await request("tools/call", { name: "save_lote", arguments: { pieces: [PIECE] } }),
    ).toMatchObject({ result: { isError: false } })
    expect(lotes.list().lotes).toHaveLength(1)
    expect(
      await request("tools/call", { name: "save_lote", arguments: { pieces: [] } }),
    ).toMatchObject({ result: { isError: true } })
    const pieceId = lotes.list().pieces[0]?.id
    expect(
      await request("tools/call", {
        name: "create_design",
        arguments: { pieceId, revision: 1, size: "1080x1080", html: "<p>a</p>", css: "p{top:0}" },
      }),
    ).toMatchObject({
      result: { content: [{ type: "text" }, { type: "image", mimeType: "image/jpeg" }] },
    })
    expect(await request("resources/list")).toMatchObject({ error: { code: -32601 } })
  })

  it("is added without touching the user's servers or settings sources", () => {
    const options = compileClaudeOptions({
      selection: { provider: "claude", model: "claude-opus-4-7", options: [] },
      cwd: dir,
      env: {},
      session: { sessionId: "s" },
      toolServer: claudeToolServer(tools(), "main"),
    })
    expect(Object.keys(options.mcpServers ?? {})).toEqual([CLAUDE_TOOL_SERVER])
    expect(options.settings).toMatchObject({
      permissions: { allow: [`mcp__${CLAUDE_TOOL_SERVER}`] },
    })
    expect(options).not.toHaveProperty("strictMcpConfig")
    expect(options).not.toHaveProperty("settingSources")
    expect(options).not.toHaveProperty("allowedTools")
  })
})

describe("the memory tools", () => {
  const memoriesOf = (installed: boolean, memory: Partial<ConversationMemory>): Memories => ({
    installed: () => installed,
    of: () => memory as ConversationMemory,
  })

  it("appear only while the memory is installed", () => {
    const names = (installed: boolean) =>
      tools(memoriesOf(installed, {})).definitions.map(({ name }) => name)
    expect(names(true)).toContain("mem_save")
    expect(names(false)).not.toContain("mem_save")
  })

  it("work without a client and refuse to choose a project", async () => {
    const saved: unknown[] = []
    const own = tools(
      memoriesOf(true, {
        save: async (draft) => {
          saved.push(draft)
          return { id: 7 }
        },
      }),
    )
    const draft = { title: "Tono", content: "Cercano", type: "preference" }
    expect(await own.call("sin-cliente", "mem_save", draft)).toEqual({ ok: true, text: '{"id":7}' })
    expect((await own.call("main", "mem_save", { ...draft, project: "otro" })).ok).toBe(false)
    expect((await own.call("main", "mem_save", { ...draft, type: "otro" })).ok).toBe(false)
    expect(saved).toEqual([draft].map(({ title, content, type }) => ({ type, title, content })))
  })

  it("give the agent no way to approve a lesson", async () => {
    const update = vi.fn()
    const own = tools(memoriesOf(true, { update }))
    const approve = { id: 1, revision: 1 }
    for (const name of ["mem_approve", "memory_entries", "approve_lesson"]) {
      expect((await own.call("main", name, approve)).text).toContain("unknown_tool")
    }
    const changed = { id: 1, content: "Cercano", approve }
    expect((await own.call("main", "mem_update", changed)).ok).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it("answer a refusal when the memory fails", async () => {
    const own = tools(memoriesOf(true, { search: () => Promise.reject(new Error("private")) }))
    const { ok, text } = await own.call("main", "mem_search", { query: "tono" })
    expect(ok).toBe(false)
    expect(text).toContain("La memoria no está disponible ahora.")
    expect(text).not.toContain("private")
  })
})

describe("the brand tools", () => {
  const CAPTION = "¡Hola, vecina!\nHoy hay pan."
  const post = () => paintedPng(540, 540, (_x, y) => (y >= 480 ? [15, 76, 74] : [255, 241, 220]))

  async function references(count: number) {
    const ids: string[] = []
    for (let index = 0; index < count; index += 1) {
      ids.push((await library.add(sol, `${index}.png`, Readable.from([post()]))).file.id)
    }
    return ids
  }
  const referenceOf = (imageId: string, source = "own") => ({
    kind: "reference",
    imageId,
    source,
    network: "instagram",
    text: CAPTION,
  })

  it("measures the colours, links them to every reference and refuses invented data", async () => {
    const [one, two] = await references(2)
    const { ok, body } = await call("propose_brand", {
      changes: [
        referenceOf(one as string),
        referenceOf(two as string),
        { kind: "color", hex: "#104B4B", text: "Franja", fromImages: [one] },
        { kind: "color", hex: "#FF00AA", text: "Acento", fromImages: [one] },
        { kind: "phrase", text: "hola, vecina", fromImages: [one] },
        { kind: "phrase", text: "Compra ya", fromImages: [one] },
        { kind: "tone", text: "Cercano" },
      ],
    })
    expect(ok).toBe(true)
    expect(body.refused.map(({ index }: { index: number }) => index)).toEqual([3, 5, 6])
    const { items, proposals } = brand.sheet(sol)
    expect(items).toEqual([])
    expect(proposals.find(({ draft }) => draft?.value.kind === "color")?.draft).toMatchObject({
      value: { hex: "#0F4C4A" },
      evidence: { images: [one, two], person: false },
    })
  })

  it("does not take inspiration, or an image of another client, as the brand", async () => {
    const [mine] = await references(1)
    const { file } = await library.add(luna, "otra.png", Readable.from([post()]))
    const { body } = await call("propose_brand", {
      changes: [
        referenceOf(mine as string, "inspiration"),
        { kind: "avoid", text: "Degradados", fromImages: [mine] },
        { kind: "avoid", text: "Sombras", fromImages: [file.id] },
      ],
    })
    expect(body.refused.map(({ index }: { index: number }) => index)).toEqual([1, 2])
  })

  it("asks to look at the references before a design, unless it is different on purpose", async () => {
    const [one, two] = await references(2)
    const made = await call("propose_brand", {
      changes: [
        referenceOf(one as string),
        referenceOf(two as string),
        { kind: "layout", topic: "grid", text: "Margen de 72 px", fromPerson: true },
      ],
    })
    expect(made.body.refused).toEqual([])
    const { revision, proposals } = brand.sheet(sol)
    brand.apply({
      clientId: sol,
      revision,
      action: { kind: "accept", ids: proposals.map(({ id }) => id) },
    })
    const before = brand.sheet(sol)
    const target = tools()
    const ask = async (name: string, input: unknown) => {
      const { ok, text } = await target.call("main", name, input)
      return { ok, body: JSON.parse(text) }
    }
    const design = async (extra: object = {}) =>
      ask("create_design", {
        pieceId: await save(),
        revision: 1,
        size: "1080x1080",
        html: "<p>Hola</p>",
        css: "p{color:#fff}",
        ...extra,
      })
    expect((await design()).body).toMatchObject({ error: "look_first" })
    const other = await design({ differentOnPurpose: true })
    expect(other.ok).toBe(true)
    expect(other.body).not.toHaveProperty("compareWithPicture")
    await ask("look_at_image", { imageId: one })
    await ask("look_at_image", { imageId: two })
    expect((await design()).body).toMatchObject({ compareWithPicture: ["Margen de 72 px"] })
    expect(brand.sheet(sol)).toEqual(before)
  })

  it("prepares a piece in one call and counts the references it shows as seen", async () => {
    const ids = await references(2)
    await call("propose_brand", { changes: ids.map((id) => referenceOf(id)) })
    const { revision, proposals } = brand.sheet(sol)
    brand.apply({
      clientId: sol,
      revision,
      action: { kind: "accept", ids: proposals.map(({ id }) => id) },
    })
    const pieceId = await save()
    const target = tools()
    const ask = async (name: string, input: object = {}) => {
      const answer = await target.call("main", name, input)
      return { ...answer, body: JSON.parse(answer.text) }
    }
    const { body, preview } = await ask("prepare_piece")
    expect(preview).toBeDefined()
    expect(body.brand).toEqual((await ask("read_brand")).body)
    expect(body.library).toEqual((await ask("list_imports")).body)
    expect(body.saved).toEqual((await ask("read_lotes")).body)
    expect(body.references.images).toMatchObject(
      ids.map((imageId, index) => ({ number: index + 1, imageId })),
    )
    const made = await ask("create_design", {
      pieceId,
      revision: 1,
      size: "1080x1080",
      html: "<p>Hola</p>",
      css: "p{color:#fff}",
    })
    expect(made.ok).toBe(true)
  })

  it("prepares a piece without a picture when there are no references", async () => {
    const answer = await tools().call("main", "prepare_piece", {})
    expect(answer.ok).toBe(true)
    expect(answer.preview).toBeUndefined()
    expect(JSON.parse(answer.text)).toMatchObject({
      brand: { confirmed: [] },
      library: { total: 0 },
      saved: { lotes: [] },
      references: { images: [] },
    })
  })
})

describe("the question for the person", () => {
  const option = (label: string, extra: object = {}) => ({ label, ...extra })
  const question = (options: object[], extra: object = {}) => ({
    header: "Tono",
    question: "¿Qué tono prefieres?",
    options,
    ...extra,
  })

  it("opens one card and answers with the words of the person, with or without a client", async () => {
    reply = async () => ({ q1: "Cercano", q2: ["Instagram", "Otra red"] })
    const input = {
      questions: [
        question([option("Cercano", { description: "Como un amigo" }), option("Formal")]),
        question([option("Instagram"), option("TikTok")], {
          header: "Redes",
          question: "¿Dónde?",
          multiSelect: true,
        }),
      ],
    }
    for (const threadId of ["main", "new-9"]) {
      expect(await call("ask_person", input, threadId)).toEqual({
        ok: true,
        body: {
          answers: [
            { question: "¿Qué tono prefieres?", answer: "Cercano" },
            { question: "¿Dónde?", answer: ["Instagram", "Otra red"] },
          ],
        },
      })
    }
    expect(asked[0]?.[0]).toEqual({
      id: "q1",
      header: "Tono",
      question: "¿Qué tono prefieres?",
      options: [
        { label: "Cercano", description: "Como un amigo" },
        { label: "Formal", description: "" },
      ],
      multiSelect: false,
      required: true,
    })
  })

  it("shows only images of the client and valid colours, and keeps the text of the rest", async () => {
    const id = "11111111-1111-4111-8111-111111111111"
    mkdirSync(join(dir, "media", sol), { recursive: true })
    writeFileSync(join(dir, "media", sol, `${id}.png`), pngOf(1080, 1080))
    const options = [
      option("A", { imageId: id }),
      option("B", { imageId: "https://example.com/a.png", color: "red" }),
      option("C", { imageId: "../../secret", color: "#F2703A" }),
    ]
    await call("ask_person", { questions: [question(options)] })
    expect(asked[0]?.[0]?.options).toEqual([
      { label: "A", description: "", image: { clientId: sol, id, mime: "image/png" } },
      { label: "B", description: "" },
      { label: "C", description: "", color: "#F2703A" },
    ])
    clientOf["new-2"] = luna
    await call("ask_person", { questions: [question(options)] }, "new-2")
    expect(asked[1]?.[0]?.options[0]).toEqual({ label: "A", description: "" })
  })

  it.each([
    ["questions", { questions: [] }],
    ["questions", { questions: Array(5).fill(question([option("A"), option("B")])) }],
    ["questions[0].options", { questions: [question([option("A")])] }],
    ["questions[0].options", { questions: [question([option("A"), option("A")])] }],
    ["questions[0].options[1].label", { questions: [question([option("A"), option(" ")])] }],
    ["questions[0].options[0].html", { questions: [question([option("A", { html: "x" })])] }],
  ])("refuses %s without opening a card", async (field, input) => {
    expect((await call("ask_person", input)).body).toMatchObject({
      error: "malformed_request",
      field,
    })
    expect(asked).toEqual([])
  })

  it("says when the person closed it and ends when the turn stops", async () => {
    const input = { questions: [question([option("A"), option("B")])] }
    expect((await call("ask_person", input)).body).toEqual({ dismissed: true })
    reply = (signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve(null)))
    const own = tools()
    const waiting = own.call("main", "ask_person", input)
    own.cancel("main")
    expect(JSON.parse((await waiting).text)).toMatchObject({ error: "cancelled" })
  })
})

describe("checking the brand", () => {
  const paint = (shift: number) =>
    paintedPng(1080, 1080, (x, y) =>
      x >= 200 + shift && x < 440 + shift && y >= 200 && y < 440 ? [224, 68, 43] : [255, 241, 222],
    )
  const picture = () => paintedPng(300, 300, (x, y) => [(x * 7) % 256, (y * 5) % 256, 90])
  const answer = (text: string) => JSON.parse(text)
  const question = {
    questions: [
      { header: "Marca", question: "¿Igual?", options: [{ label: "Sí" }, { label: "No" }] },
    ],
  }

  async function client() {
    const post = await library.add(sol, "post.png", Readable.from([paint(0)]))
    const photo = await library.add(sol, "foto.png", Readable.from([picture()]))
    const evidence = { images: [post.file.id], person: false }
    const reference = {
      kind: "reference",
      imageId: post.file.id,
      network: "instagram",
      text: "Hola",
    } as const
    brand.propose(
      sol,
      [
        { draft: { value: { ...reference, source: "own" }, evidence } },
        { draft: { value: { kind: "color", hex: "#E0442B", text: "Sello" }, evidence } },
        { draft: { value: { kind: "color", hex: "#FFF1DE", text: "Fondo" }, evidence } },
      ],
      [],
      [],
    )
    const { revision, proposals } = brand.sheet(sol)
    const ids = proposals.map(({ id }) => id)
    brand.apply({ clientId: sol, revision, action: { kind: "accept", ids } })
    return { post: post.file.id, photo: photo.file.id }
  }

  it("rebuilds a post at most three times, keeps the closest and stays out of the pieces", async () => {
    const { post, photo } = await client()
    const kit = tools()
    const use = async (name: string, input: object) =>
      answer((await kit.call("main", name, input)).text)
    const recreate = (html = "<p>Hola</p>", css = "p{color:#fff}") =>
      use("create_design", { recreates: post, size: "1080x1080", html, css })

    expect((await recreate()).error).toBe("look_first")
    await use("look_at_image", { imageId: post })
    expect((await recreate("", "")).message).toContain("Escribe tú")
    expect((await recreate(`<img src="${post}" alt="">`)).error).toBe("original_inside")

    design = async () => ({ png: paint(240), preview: Buffer.from("x") })
    const far = await recreate(`<img src="${photo}" alt="">`)
    expect(far).toMatchObject({ recreates: post, attemptsLeft: 2 })
    expect(far.differences).not.toEqual([])
    expect((await use("ask_person", question)).error).toBe("correct_first")
    expect((await use("propose_brand", { changes: [] })).error).toBe("correct_first")

    design = async () => ({ png: paint(0), preview: Buffer.from("x") })
    const near = await recreate()
    expect(near).toMatchObject({ attemptsLeft: 1, differences: [] })
    design = async () => ({ png: paint(240), preview: Buffer.from("x") })
    const worse = await recreate()
    expect(worse).toMatchObject({ recreationId: near.recreationId, attemptsLeft: 0 })
    expect(worse.kept).toContain("conserva el intento anterior")
    expect((await recreate()).error).toBe("no_attempts_left")

    expect(library.recreations(sol).map(({ file }) => file.id)).toEqual([near.recreationId])
    expect(library.list(sol)).toHaveLength(2)
    const pieceId = await save()
    const used = await use("use_image", { pieceId, revision: 1, imageId: near.recreationId })
    expect(used.error).toBeDefined()
    expect(saved(pieceId).media).toEqual([])
    expect((await use("read_brand", {})).recreations).toEqual([
      { recreates: post, designId: near.recreationId },
    ])
  })

  it("lets the agent ask when the render fails, but not when the design can be corrected", async () => {
    const { post } = await client()
    const kit = tools()
    const use = async (name: string, input: object) =>
      answer((await kit.call("main", name, input)).text)
    const recreate = (html = "<p>Hola</p>") =>
      use("create_design", { recreates: post, size: "1080x1080", html, css: "p{color:#fff}" })
    const failing = (code: string) => async () => {
      throw new AgentToolError(code, "No")
    }
    await use("look_at_image", { imageId: post })
    design = async () => ({ png: paint(240), preview: Buffer.from("x") })
    await recreate()

    design = failing("check_failed")
    expect((await recreate()).error).toBe("check_failed")
    expect((await recreate("")).error).toBe("malformed_request")
    expect((await use("ask_person", question)).error).toBe("correct_first")

    design = failing("render_failed")
    expect((await recreate()).error).toBe("render_failed")
    await use("ask_person", question)
    expect(asked).toHaveLength(1)
    expect((await use("propose_brand", { changes: [] })).error).not.toBe("correct_first")
  })

  it("lets other work run between pictures and stops when the person stops it", async () => {
    const { post, photo } = await client()
    const other = await library.add(sol, "otro.png", Readable.from([paint(120)]))
    const value = {
      kind: "reference",
      imageId: other.file.id,
      source: "own",
      network: "instagram",
      text: "Otra",
    } as const
    const evidence = { images: [other.file.id], person: false }
    brand.propose(sol, [{ draft: { value, evidence } }], [], [])
    const kit = tools()
    await kit.call("main", "look_at_image", { imageId: post })
    let drawn = false
    design = async () => {
      drawn = true
      return { png: paint(0), preview: Buffer.from("x") }
    }
    const input = { recreates: post, size: "1080x1080", css: "p{color:#fff}" }
    const pending = kit.call("main", "create_design", {
      ...input,
      html: `<img src="${photo}" alt="">`,
    })
    setImmediate(() => kit.cancel("main"))
    expect(answer((await pending).text).error).toBe("cancelled")
    expect(drawn).toBe(false)
  })
})

describe("a program that is not installed", () => {
  const SOURCE = { size: "1080x1080", html: "<p>Uno</p>", css: "p{top:0}" }
  let install: VideoInstallState
  let supported: boolean

  beforeEach(() => {
    install = { state: "absent" }
    supported = true
    const ready = fakeSuite()
    suite = fakeSuite({
      status: () => {
        const status = ready.status()
        return { ...status, browser: { ...status.browser, supported, install } }
      },
      designTools: () => {
        if (install.state === "installed") return ready.designTools()
        throw new MissingPartError("browser_missing", "browser", "Falta el navegador.")
      },
    })
    reply = (signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(null), { once: true })
      })
  })

  async function pending(kit = tools(), threadId = "main") {
    const pieceId = await save(threadId)
    const cards = asked.length
    const work = kit.call(threadId, "create_design", { pieceId, revision: 1, ...SOURCE })
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(cards))
    return { pieceId, work }
  }

  const errorOf = async (work: Promise<{ readonly text: string }>) =>
    JSON.parse((await work).text).error

  it("offers it in the chat, waits and makes the piece once", async () => {
    const draws = vi.fn(design)
    design = draws
    const { pieceId, work } = await pending()
    expect(asked.at(-1)).toMatchObject([{ id: "install", install: { part: "browser" } }])
    install = { state: "installing", percent: 40 }
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(draws).not.toHaveBeenCalled()
    install = { state: "installed" }
    expect((await work).ok).toBe(true)
    expect(draws).toHaveBeenCalledTimes(1)
    expect(asked).toHaveLength(1)
    expect(saved(pieceId).media).toHaveLength(1)
  })

  it("keeps waiting after a failure until a retry works", async () => {
    const { work } = await pending()
    install = { state: "failed", message: "Sin conexión." }
    await new Promise((resolve) => setTimeout(resolve, 20))
    install = { state: "installing", percent: 10 }
    await new Promise((resolve) => setTimeout(resolve, 20))
    install = { state: "installed" }
    expect((await work).ok).toBe(true)
    expect(asked).toHaveLength(1)
  })

  it("does not ask again in the same answer after a no", async () => {
    reply = async () => null
    const kit = tools()
    const { pieceId, work } = await pending(kit)
    expect(await errorOf(work)).toBe("install_declined")
    const again = { pieceId, revision: 1, ...SOURCE }
    expect(await errorOf(kit.call("main", "create_design", again))).toBe("install_declined")
    expect(asked).toHaveLength(1)
    expect(saved(pieceId).media).toEqual([])
    kit.cancel("main")
    expect(await errorOf(kit.call("main", "create_design", again))).toBe("install_declined")
    expect(asked).toHaveLength(2)
  })

  it("goes on when the person closes the card of a finished installation", async () => {
    let closeCard = (): void => undefined
    reply = () =>
      new Promise((resolve) => {
        closeCard = () => resolve(null)
      })
    const { pieceId, work } = await pending()
    install = { state: "installed" }
    closeCard()
    expect((await work).ok).toBe(true)
    expect(saved(pieceId).media).toHaveLength(1)
  })

  it("stops waiting when the person stops the answer", async () => {
    const kit = tools()
    const { pieceId, work } = await pending(kit)
    kit.cancel("main")
    expect(await errorOf(work)).toBe("cancelled")
    expect(saved(pieceId).media).toEqual([])
  })

  it("shows one card per conversation and both go on with one installation", async () => {
    clientOf = { main: sol, "new-2": luna }
    const kit = tools()
    const first = await pending(kit)
    const pieceId = await save()
    const second = kit.call("main", "create_design", { pieceId, revision: 1, ...SOURCE })
    const other = await pending(kit, "new-2")
    expect(asked).toHaveLength(2)
    install = { state: "installed" }
    const results = await Promise.all([first.work, second, other.work])
    expect(results.map(({ ok }) => ok)).toEqual([true, true, true])
  })

  it("gives up only when nothing moves for a long time", async () => {
    installWaitMs = 40
    const { work } = await pending()
    expect(await errorOf(work)).toBe("install_slow")
  })

  it("offers nothing on a computer that cannot run it", async () => {
    supported = false
    const pieceId = await save()
    expect(await call("create_design", { pieceId, revision: 1, ...SOURCE })).toMatchObject({
      ok: false,
      body: { error: "video_unsupported" },
    })
    expect(asked).toEqual([])
  })

  it("knows which program each refusal needs", () => {
    expect(missingPart(new LibraryError("converter_missing", "x"))).toBe("ffmpeg")
    expect(missingPart(new MissingPartError("speech_missing", "speech", "x"))).toBe("speech")
    expect(missingPart(new AgentToolError("check_failed", "x"))).toBeUndefined()
  })
})
