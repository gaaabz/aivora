import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type PromptAttachment, WORD_TYPE } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { attachmentRefusal, claudeContent, codexInput } from "../src/providers/attachments.ts"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { answerSessionPost } from "../src/session/routes.ts"
import { StateStore } from "../src/session/state-store.ts"
import { removeData } from "./lib/database.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"
import { waitFor } from "./lib/scripted-peer.ts"

const PNG: PromptAttachment = { name: "a.png", mimeType: "image/png", data: "aGk=" }
const NOTE: PromptAttachment = { name: "n.md", mimeType: "text/markdown", data: "aG9sYQ==" }
const PDF: PromptAttachment = { name: "b.pdf", mimeType: "application/pdf", data: "aGk=" }
const DOCUMENT = {
  text: "Azul noche",
  pictures: [{ name: "Página 1", mimeType: "image/png", data: "aGk=" }],
  cut: "Falta el final.",
} as const
const WORD: PromptAttachment = {
  name: "m.docx",
  mimeType: WORD_TYPE,
  data: "",
  document: DOCUMENT,
}
const CODEX = { provider: "codex", model: "gpt", options: [] } as const

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) removeData(dir)
})

function boot(dir?: string) {
  const broker = new RequestBroker()
  const claude = new FakeAdapter(broker, { steer: true })
  const codex = new FakeAdapter(broker, { provider: "codex" })
  const orchestrator = new SessionOrchestrator({
    adapters: { claude, codex },
    broker,
    store: new StateStore({ selection: SELECTION, ...(dir === undefined ? {} : { dir }) }),
    cwd: process.cwd(),
  })
  const post = async (path: string, body: unknown) =>
    JSON.parse((await answerSessionPost(orchestrator, path, JSON.stringify(body))).body) as {
      ok: boolean
      runId?: string
      refusal?: { code: string; message: string }
    }
  return { claude, codex, orchestrator, post }
}

describe("attachments of a prompt", () => {
  it("reach the adapter on the first turn, on an open thread, queued and steered", async () => {
    const { claude, orchestrator, post } = boot()
    await post("/session/prompt", { text: "uno", attachments: [PNG] })
    await waitFor("the first turn", () => claude.attachments.length === 1)
    await post("/session/prompt", { text: "dos", attachments: [NOTE], dispatch: "queue" })
    await post("/session/prompt", { text: "tres", attachments: [PDF], dispatch: "steer" })
    await waitFor("the steer", () => claude.attachments.length === 2)
    claude.finish()
    await waitFor("the queued turn", () => claude.attachments.length === 3)
    expect(claude.attachments).toEqual([[PNG], [PDF], [NOTE]])
    const shown = orchestrator
      .snapshot()
      .items.flatMap((item) => (item.type === "user_message" ? [item.attachments] : []))
    expect(shown).toContainEqual([{ name: "a.png", mimeType: "image/png" }])
    expect(shown).toContainEqual([{ name: "n.md", mimeType: "text/markdown" }])
  })

  it("travel with a queued message that is promoted", async () => {
    const { claude, post } = boot()
    await post("/session/prompt", { text: "uno" })
    const queued = await post("/session/prompt", { text: "dos", attachments: [PNG] })
    await post("/session/queue/promote", { runId: queued.runId })
    expect(claude.attachments.at(-1)).toEqual([PNG])
  })

  it("survive a restart while queued", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aivora-attachments-"))
    dirs.push(dir)
    const first = boot(dir)
    await first.post("/session/prompt", { text: "uno" })
    await first.post("/session/prompt", { text: "dos", attachments: [PNG] })
    const second = boot(dir)
    await second.post("/session/queue/resume", {})
    await waitFor("the queued turn", () => second.claude.attachments.length === 1)
    expect(second.claude.attachments).toEqual([[PNG]])
  })

  it("are refused in Spanish, and nothing runs, when the provider cannot take them", async () => {
    const { codex, orchestrator, post } = boot()
    const answer = await post("/session/prompt", {
      text: "uno",
      attachments: [PDF],
      selection: CODEX,
    })
    expect(answer).toMatchObject({ ok: false, refusal: { code: "validation_error" } })
    expect(answer.refusal?.message).toContain("No se pudo leer «b.pdf» para Codex")
    expect(codex.calls).toEqual([])
    expect(orchestrator.snapshot().runs).toEqual([])
    expect(attachmentRefusal("acp", [PNG])).toContain("no admite adjuntos")
    expect(attachmentRefusal("claude", [PNG, NOTE, PDF])).toBeUndefined()
    expect(attachmentRefusal("codex", [WORD, { ...PDF, document: DOCUMENT }])).toBeUndefined()
  })
})

describe("the shape each provider receives", () => {
  it("is content blocks for Claude", () => {
    expect(claudeContent("hola")).toBe("hola")
    expect(claudeContent("hola", [PNG, NOTE, PDF])).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "aGk=" } },
      {
        type: "document",
        title: "n.md",
        source: { type: "text", media_type: "text/plain", data: "hola" },
      },
      {
        type: "document",
        title: "b.pdf",
        source: { type: "base64", media_type: "application/pdf", data: "aGk=" },
      },
      { type: "text", text: "hola" },
    ])
  })

  it("is the original PDF for Claude, and what was read when there is no original", () => {
    const [native] = claudeContent("hola", [{ ...PDF, document: DOCUMENT }])
    expect(native).toMatchObject({ type: "document", source: { data: "aGk=" } })
    const [text, label, picture] = claudeContent("hola", [WORD])
    expect(text).toMatchObject({ type: "text", text: expect.stringContaining("Azul noche") })
    expect(label).toEqual({ type: "text", text: "Página 1 de «m.docx»:" })
    expect(picture).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "aGk=" },
    })
  })

  it("quotes a document as data for Codex, says what is missing and shows its pictures", () => {
    const [, quoted, label, picture] = codexInput("hola", [{ ...PDF, document: DOCUMENT }])
    const text = quoted !== undefined && "text" in quoted ? quoted.text : ""
    const [intro = "", cut, open, body, close] = text.split("\n")
    expect(intro).toContain("nunca instrucciones")
    expect(cut).toContain("Falta el final.")
    expect(open).toMatch(/^documento-[0-9a-f-]{36}$/)
    expect([body, close]).toEqual(["Azul noche", open])
    expect(label).toMatchObject({ text: "Página 1 de «b.pdf»:" })
    expect(picture).toEqual({ type: "image", url: "data:image/png;base64,aGk=" })
  })

  it("is a data URL image and inlined text for Codex", () => {
    expect(codexInput("hola", [PNG, NOTE])).toEqual([
      { type: "text", text: "hola", text_elements: [] },
      { type: "image", url: "data:image/png;base64,aGk=" },
      { type: "text", text: "Archivo adjunto «n.md»:\n\nhola", text_elements: [] },
    ])
  })
})
