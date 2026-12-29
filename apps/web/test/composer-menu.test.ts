import type { MentionFile, PromptReference } from "@aivora/contracts"
import { splitReferences, usedReferences } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { createAgentTools } from "../../backend/src/agent-tools/agent-tools.ts"
import { skillCall } from "../../backend/src/mentions/skill-tools.ts"
import { ComposerMenuView } from "../src/chat/composer-menu"
import {
  type CommandSources,
  commandGroups,
  detectTrigger,
  fileGroups,
  withoutTrigger,
  withReference,
} from "../src/chat/composer-menu-model"
import { promptOptionsOf } from "../src/chat/send"
import { createSessionControl } from "../src/chat/session-control"
import { ProviderRowView } from "../src/chat/timeline/provider-timeline"
import { beginQueueEdit } from "../src/chat/use-turn-controls"
import { loadSkillLibrary } from "../src/settings/skill-library"

const at = (text: string) => detectTrigger(text, text.length)
const file = (path: string): MentionFile => ({
  name: path.split("/").at(-1) ?? path,
  type: "document",
  target: { kind: "folder", clientId: "ca", path },
})
const LOGO: PromptReference = { kind: "library", clientId: "ca", id: "1", label: "@logo final.png" }

const SOURCES: CommandSources = {
  search: "",
  atStart: true,
  hasModel: true,
  skills: [
    {
      id: "aivora.skill.video",
      name: "Vídeo",
      purpose: "Enseña a crear reels",
      author: "Aivora",
      license: "",
      version: "1",
      texts: [],
    },
  ],
  provider: "claude",
  commands: [{ name: "review", description: "Review a change" }],
}
const names = (sources: Partial<CommandSources>) =>
  commandGroups({ ...SOURCES, ...sources }).map(({ key, items }) => [
    key,
    ...items.map(({ name }) => name),
  ])

describe("when the menu opens", () => {
  it("opens with @ and / at the start of a word", () => {
    expect(at("mira @lo")).toEqual({ kind: "file", token: "@lo", start: 5 })
    expect(at("(@lo")).toEqual({ kind: "file", token: "@lo", start: 1 })
    expect(at("/vid")).toEqual({ kind: "command", token: "/vid", start: 0 })
    expect(at("usa\n/vid")).toEqual({ kind: "command", token: "/vid", start: 4 })
  })

  it.each([
    "ana@correo.com",
    "el 12/05/2026",
    "C/ Mayor 3",
    "y/o",
    "/home/ana",
    "C:\\fotos/a",
    "https://x.com/@ana",
    "@logo.png listo",
    "hola",
    "",
  ])("stays closed in %j", (text) => {
    expect(at(text)).toBeNull()
  })
})

describe("the groups of the menu", () => {
  it("shows the commands of Aivora, its skills and those of the provider", () => {
    expect(names({})).toEqual([
      ["app", "Nuevo chat", "Cambiar modelo", "Adjuntar"],
      ["skills", "Vídeo"],
      ["provider", "review"],
    ])
    expect(names({ hasModel: false })[0]).toEqual(["app", "Nuevo chat", "Adjuntar"])
  })

  it("finds a skill by its name or by what it is for", () => {
    expect(names({ search: "video" })).toEqual([["skills", "Vídeo"]])
    expect(names({ search: "reels" })).toEqual([["skills", "Vídeo"]])
    expect(names({ search: "zzz" })).toEqual([])
  })

  it("shows only skills that the agent has a tool to read", async () => {
    const { own, reviewed } = await loadSkillLibrary()
    expect(own.length).toBeGreaterThan(0)
    expect(reviewed.length).toBeGreaterThan(0)
    const tools = createAgentTools({ videos: {} } as Parameters<typeof createAgentTools>[0])
    const known = JSON.stringify(tools.definitions)
    for (const { id, texts } of [...own, ...reviewed]) {
      const call = skillCall(id)
      expect(known, id).toContain(`"${call?.tool}"`)
      if (call?.documents !== undefined) {
        expect(call.documents, id).toEqual(expect.arrayContaining(texts.map((text) => text.id)))
      }
    }
  })

  it("offers in the middle of a message only what works there", () => {
    expect(names({ atStart: false })).toEqual([["skills", "Vídeo"]])
    expect(names({ atStart: false, provider: "codex" }).map(([key]) => key)).toEqual([
      "skills",
      "provider",
    ])
    expect(names({ provider: undefined }).map(([key]) => key)).toEqual(["app", "skills"])
  })

  it("shows the name, the type and the place of a file", () => {
    const [group] = fileGroups([file("fotos/local.pdf"), file("menu.pdf")])
    expect(group?.items.map(({ name, description }) => [name, description])).toEqual([
      ["local.pdf", "Archivo · fotos"],
      ["menu.pdf", "Archivo · Carpeta del cliente"],
    ])
  })

  it("tells a screen reader the list, its groups and the chosen option", () => {
    const groups = commandGroups(SOURCES)
    const html = renderToStaticMarkup(
      createElement(ComposerMenuView, {
        id: "menu",
        kind: "command",
        groups,
        activeKey: "app:model",
        note: null,
        onHighlight: () => undefined,
        onChoose: () => undefined,
      }),
    )
    expect(html).toContain('role="listbox"')
    expect(html).toContain('aria-label="Skills de Aivora"')
    expect(html).toMatch(/id="menu-1" aria-selected="true"/)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html.match(/touch:min-h-11/g)).toHaveLength(5)
  })
})

describe("the label in the box", () => {
  const choose = (text: string, references: readonly PromptReference[], path: string) => {
    const trigger = at(text)
    if (trigger === null) throw new Error("no menu")
    return withReference({ text, references }, trigger, file(path))
  }

  it("writes the name, never the path, and keeps two files with one name apart", () => {
    const first = choose("mira @lo", [], "fotos/logo.png")
    expect(first.text).toBe("mira @logo.png ")
    expect(first.cursor).toBe(first.text.length)
    const second = choose(`${first.text}@lo`, first.references, "marca/logo.png")
    expect(second.text).toBe("mira @logo.png @logo.png (2) ")
    expect(second.references.map((one) => "path" in one && one.path)).toEqual([
      "fotos/logo.png",
      "marca/logo.png",
    ])
    const again = choose(`${first.text}@lo`, first.references, "fotos/logo.png")
    expect(again.text).toBe("mira @logo.png @logo.png ")
    expect(again.references).toHaveLength(1)
  })

  it("removes the text of a command that Aivora runs", () => {
    const trigger = at("/mod")
    if (trigger === null) throw new Error("no menu")
    expect(withoutTrigger("/mod", trigger)).toBe("")
  })

  it("loses its reference when it is deleted, and keeps it when it is copied", () => {
    expect(usedReferences("usa @logo final.png.", [LOGO])).toEqual([LOGO])
    expect(usedReferences("usa @logo final.pn", [LOGO])).toEqual([])
    expect(usedReferences("a@logo final.png", [LOGO])).toEqual([])
    expect(usedReferences("@logo final.pngs", [LOGO])).toEqual([])
    const copied = "@logo final.png y @logo final.png"
    expect(splitReferences(copied, [LOGO])).toEqual([LOGO, " y ", LOGO])
    expect(usedReferences(copied, [LOGO])).toEqual([LOGO])
  })

  it("is what the sent message shows", () => {
    const html = renderToStaticMarkup(
      createElement(ProviderRowView, {
        row: {
          kind: "provider-user",
          id: "u",
          text: "usa @logo final.png ya",
          references: [{ ...LOGO, id: "id-interno" }],
          steered: false,
          status: "completed",
        },
      }),
    )
    expect(html).toMatch(/data-slot-name="reference"[^>]*>@logo final\.png<\/span> ya/)
    expect(html).not.toContain("id-interno")
  })
})

describe("sending and the queue", () => {
  const TURN = {
    providerId: "claude",
    model: "m",
    options: [],
    runtimeMode: "auto",
    interactionMode: "default",
  } as const

  it("sends the references only when there are some", () => {
    expect(promptOptionsOf({ ...TURN, references: [LOGO] })).toMatchObject({ references: [LOGO] })
    expect(promptOptionsOf({ ...TURN, references: [] })).not.toHaveProperty("references")
  })

  it("keeps them when a queued message is edited", async () => {
    const queue = vi.fn(async () => ({ ok: true }))
    const unused = async () => ({ ok: true })
    const control = createSessionControl(
      { prompt: unused, interrupt: unused, forceStop: unused, queue, respond: unused },
      () => undefined,
    )
    await control.edit("r1", "usa @logo final.png", [LOGO])
    expect(queue).toHaveBeenCalledWith({
      action: "edit",
      runId: "r1",
      text: "usa @logo final.png",
      references: [LOGO],
    })
    const run = { runId: "r1", text: "x", position: 1 }
    const first = beginQueueEdit(null, "borrador", run, [LOGO])
    const second = beginQueueEdit(first.editing, "x", { ...run, runId: "r2" }, [])
    expect(second.editing).toMatchObject({ saved: "borrador", savedReferences: [LOGO] })
  })
})
