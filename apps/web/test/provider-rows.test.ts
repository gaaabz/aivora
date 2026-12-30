import type { ProviderEvent, TurnItem } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import type { ProviderRow, ProviderWorkEntry } from "../src/chat/model/rows"
import { projectProviderRows, summarizeWorkEntries } from "../src/chat/provider-rows"
import { reduceProviderEvents } from "../src/chat/provider-state"
import {
  COMMAND_EVENTS,
  INTERRUPTED_EVENTS,
  NOTICE_EVENTS,
  STEER_EVENTS,
  STREAMING_TEXT_DONE_EVENTS,
  STREAMING_TEXT_EVENTS,
  THINKING_EVENTS,
  THOUGHT_TWICE_EVENTS,
  WORK_GROUP_EVENTS,
} from "./provider-events-fixture"

function rows(events: readonly ProviderEvent[]): readonly ProviderRow[] {
  return projectProviderRows(reduceProviderEvents(events))
}

function only<K extends ProviderRow["kind"]>(
  list: readonly ProviderRow[],
  kind: K,
): Extract<ProviderRow, { kind: K }>[] {
  return list.filter((row): row is Extract<ProviderRow, { kind: K }> => row.kind === kind)
}

describe("projectProviderRows", () => {
  it("streams the assistant text with a cursor and ends with one message without it", () => {
    const streaming = only(rows(STREAMING_TEXT_EVENTS), "provider-assistant")
    expect(streaming).toHaveLength(1)
    expect(streaming[0]).toMatchObject({ text: "Uno, dos, tres.", streaming: true })

    const done = only(rows(STREAMING_TEXT_DONE_EVENTS), "provider-assistant")
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ text: "Uno, dos, tres.", streaming: false })
  })

  it("labels reasoning Pensando while it streams and folds finished blocks", () => {
    const thinking = only(rows(THINKING_EVENTS), "provider-thinking")
    expect(thinking).toHaveLength(1)
    expect(thinking[0]).toMatchObject({ label: "Pensando", active: true, preview: "Leo el pedido" })

    const thought = only(rows(THOUGHT_TWICE_EVENTS), "provider-thinking")
    expect(thought).toHaveLength(1)
    expect(thought[0]).toMatchObject({ label: "Pensó (×2)", active: false, count: 2 })
  })

  it("labels commands by state and keeps their output", () => {
    const [group] = only(rows(COMMAND_EVENTS), "provider-work-group")
    const commands = group?.entries.filter(
      (entry): entry is Extract<ProviderWorkEntry, { kind: "command" }> => entry.kind === "command",
    )
    expect(commands?.map((entry) => entry.label)).toEqual([
      "Comando fallido",
      "Comando detenido",
      "Comando rechazado",
    ])
    expect(commands?.[0]).toMatchObject({ output: "1 failed\n", exitCode: 1, command: "pnpm test" })
  })

  it("summarizes a finished work group and folds it", () => {
    const [group] = only(rows(WORK_GROUP_EVENTS), "provider-work-group")
    expect(group?.summary).toBe("Leyó 2 archivos, cambió 1 archivo y ejecutó 1 comando")
    expect(group).toMatchObject({ active: false, failures: 0 })
    expect(group?.entries.find((entry) => entry.kind === "file-change")).toMatchObject({
      path: "a.ts",
      additions: 3,
      deletions: 1,
      diff: "@@ -1 +1 @@",
    })
  })

  it("says in a folded group what runs now and how many steps failed", () => {
    const ended: ProviderEvent = {
      seq: COMMAND_EVENTS.length + 1,
      type: "run.updated",
      run: { id: "run-1", status: "completed", updatedAt: "2026-01-01T10:00:09.000Z" },
    }
    const failed = only(rows([...COMMAND_EVENTS, ended]), "provider-work-group")[0]
    expect(failed).toMatchObject({ summary: "Ejecutó 3 comandos", active: false, failures: 1 })
    const running = only(rows(COMMAND_EVENTS.slice(0, 2)), "provider-work-group")[0]
    expect(running).toMatchObject({
      id: failed?.id,
      summary: "Ejecutando comando: pnpm test",
      active: true,
      failures: 0,
    })
  })

  it("writes the turn header from the run duration", () => {
    const [header] = only(rows(WORK_GROUP_EVENTS), "provider-turn-header")
    expect(header?.label).toBe("Trabajó durante 1 m 5 s")
    const [stopped] = only(rows(INTERRUPTED_EVENTS), "provider-turn-header")
    expect(stopped?.label).toBe("Detuviste tras 12 s")
  })

  it("places the turn header after the message that started the turn", () => {
    const kinds = rows(WORK_GROUP_EVENTS).map((row) => row.kind)
    expect(kinds).toEqual([
      "provider-user",
      "provider-turn-header",
      "provider-work-group",
      "provider-assistant",
    ])
  })

  it("marks steered user messages", () => {
    const users = only(rows(STEER_EVENTS), "provider-user")
    expect(users.map((row) => row.steered)).toEqual([false, true])
  })

  it("shows notices with their level and errors with their retry", () => {
    const list = rows(NOTICE_EVENTS)
    expect(only(list, "provider-notice")[0]).toMatchObject({
      level: "warning",
      message: "Contexto casi lleno",
    })
    expect(only(list, "provider-error").map((row) => row.retryLabel)).toEqual([
      "Reintento 2 de 5",
      "Reintento 3",
    ])
  })
})

describe("consecutive actions", () => {
  type Fields = Partial<TurnItem> & Pick<TurnItem, "type">
  const upserts = (items: readonly Fields[]): readonly ProviderEvent[] =>
    items.map((fields, index) => ({
      seq: index + 1,
      type: "item.upserted",
      item: {
        id: `i${index}`,
        runId: "run-1",
        ordinal: index,
        status: "completed",
        startedAt: null,
        completedAt: null,
        updatedAt: "2026-12-24T10:00:00.000Z",
        ...fields,
      } as TurnItem,
    }))
  const tool = (extra: object = {}): Fields => ({
    type: "dynamic_tool",
    name: "Fetch",
    input: {},
    ...extra,
  })
  const thought = (text: string): Fields => ({ type: "reasoning", text, streaming: false })
  const message = (text: string): Fields => ({ type: "assistant_message", text, streaming: false })

  it("are one row when only hidden or thinking blocks are between them", () => {
    const list = rows(
      upserts([
        tool(),
        thought(""),
        tool({ status: "failed" }),
        message(" "),
        thought("Miro"),
        tool(),
      ]),
    )
    expect(list.map(({ kind }) => kind)).toEqual(["provider-work-group"])
    const [group] = only(list, "provider-work-group")
    expect(group).toMatchObject({ summary: "Usó 3 herramientas", failures: 1, active: false })
    expect(group?.entries.map(({ kind }) => kind)).toEqual(["tool", "tool", "thinking", "tool"])
  })

  it("stay apart when the agent writes between them", () => {
    const list = rows(upserts([tool(), message("Ya la vi."), tool()]))
    expect(list.map(({ kind }) => kind)).toEqual([
      "provider-work-group",
      "provider-assistant",
      "provider-work-group",
    ])
  })
})

describe("the names of the video steps", () => {
  it("says in Spanish what each tool does", () => {
    const step = (name: string, status: "running" | "completed") => {
      const item: TurnItem = {
        id: "tool",
        runId: "run-1",
        ordinal: 1,
        type: "dynamic_tool",
        name,
        input: { videoId: "v" },
        status,
        startedAt: null,
        completedAt: null,
        updatedAt: "2026-12-22T10:00:00.000Z",
      }
      const [group] = only(rows([{ seq: 1, type: "item.upserted", item }]), "provider-work-group")
      return group?.entries[0]
    }
    expect(step("mcp__aivora__transcribe_video", "running")).toMatchObject({
      name: "Escuchando el vídeo",
      videoTarget: "v",
    })
    expect(step("mcp__aivora__correct_transcript", "completed")).toMatchObject({
      name: "Corrigió el texto",
    })
    expect(step("mcp__aivora__list_imports", "completed")).toMatchObject({
      name: "Miró la biblioteca",
    })
    expect(step("mcp__aivora__save_web_image", "completed")).toMatchObject({
      name: "Guardó una foto de internet",
    })
    expect(step("Fetch", "completed")).toMatchObject({ name: "Fetch" })
  })
})

describe("summarizeWorkEntries", () => {
  it("joins the non-zero counts in order", () => {
    expect(
      summarizeWorkEntries([
        { kind: "file-search", id: "s", pattern: "*.ts", results: [], status: "completed" },
        { kind: "tool", id: "t", name: "Grep", read: false, status: "completed" },
        { kind: "tool", id: "u", name: "Fetch", read: false, status: "completed" },
      ]),
    ).toBe("Buscó archivos y usó 2 herramientas")
  })
})
