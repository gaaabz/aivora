import type { ItemStatus, ProviderEvent, RunStatus, TurnItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { messageTimeLabel } from "../src/chat/message-time"
import type { ProviderRow } from "../src/chat/model/rows"
import { projectProviderRows } from "../src/chat/provider-rows"
import { reduceProviderEvents } from "../src/chat/provider-state"
import { ProviderTimeline } from "../src/chat/timeline/provider-timeline"
import { elapsedLabel, WorkingRow } from "../src/chat/working-row"
import { ASK_REQUEST } from "./ask-fixture"
import { STREAMING_TEXT_DONE_EVENTS, STREAMING_TEXT_EVENTS } from "./provider-events-fixture"

const SENT = "2026-12-23T10:00:00.000Z"

type Fields = Record<string, unknown> & { readonly id: string; readonly type: TurnItem["type"] }

function run(status: RunStatus, id = "r"): ProviderEvent {
  return { seq: 0, type: "run.updated", run: { id, status, updatedAt: SENT } }
}

function put(ordinal: number, fields: Fields): ProviderEvent {
  const item = {
    runId: "r",
    status: "completed",
    startedAt: SENT,
    completedAt: null,
    updatedAt: SENT,
    ...fields,
    ordinal,
  } as unknown as TurnItem
  return { seq: 0, type: "item.upserted", item }
}

const ask = (id = "u", inputIntent = "turn_start", runId = "r"): Fields => ({
  id,
  runId,
  type: "user_message",
  text: `Mensaje ${id}`,
  inputIntent,
})
const say = (id: string, text: string, streaming = false): Fields => ({
  id,
  type: "assistant_message",
  text,
  streaming,
  status: streaming ? "running" : "completed",
})
const command = (id: string, status: ItemStatus, exitCode?: number): Fields => ({
  id,
  type: "command_execution",
  command: `cmd ${id}`,
  status,
  exitCode,
})
const thought = (id: string, streaming = false): Fields => ({
  id,
  type: "reasoning",
  text: "Miro",
  streaming,
  status: streaming ? "running" : "completed",
})

function project(events: readonly ProviderEvent[]): readonly ProviderRow[] {
  return projectProviderRows(
    reduceProviderEvents(events.map((event, index) => ({ ...event, seq: index + 1 }))),
  )
}

const ids = (events: readonly ProviderEvent[]) => project(events).map(({ id }) => id)

function live(events: readonly ProviderEvent[]): unknown {
  const active = project(events).filter(
    (row) => row.kind === "provider-activity" || ("active" in row && row.active),
  )
  expect(active.length).toBeLessThanOrEqual(1)
  const [row] = active
  if (row === undefined) return null
  if (row.kind === "provider-work-group") return row.summary
  return row.kind === "provider-thinking" ? row.label : "Pensando"
}

function draw(events: readonly ProviderEvent[], markedRowId?: string): string {
  return renderToStaticMarkup(
    createElement(ProviderTimeline, { rows: project(events), markedRowId }),
  )
}

const START = [run("running"), put(1, ask())]

describe("the live row of an active turn", () => {
  it("keeps the same rows from the first command to the end of the turn", () => {
    const first = [...START, put(2, command("a", "running"))]
    const between = [...first, put(2, command("a", "completed", 0))]
    const second = [...between, put(3, command("b", "running"))]
    const written = [...second, put(3, command("b", "completed", 0)), put(4, say("t", "Ya", true))]
    const ended = [...written, put(4, say("t", "Ya")), run("completed")]

    expect(ids(START)).toEqual(["u", "turn:r", "activity"])
    for (const events of [first, between, second]) {
      expect(ids(events)).toEqual(["u", "turn:r", "a"])
    }
    expect(live(START)).toBe("Pensando")
    expect(live(first)).toBe("Ejecutando comando: cmd a")
    expect(live(between)).toBe("Ejecutando comando: cmd a")
    expect(live(second)).toBe("Ejecutando comando: cmd b")
    expect(ids(written)).toEqual(["u", "turn:r", "a", "t"])
    expect(ids(ended)).toEqual(["u", "turn:r", "a", "t"])
    for (const events of [written, ended]) {
      expect(project(events)[2]).toMatchObject({ summary: "Ejecutó 2 comandos", active: false })
    }
    expect(project(written)[1]).toMatchObject({ label: "Trabajando", since: SENT })
    expect(project(ended)[1]).not.toHaveProperty("since")
  })

  it("keeps the group while an empty answer starts", () => {
    const events = [...START, put(2, command("a", "completed", 0)), put(3, say("t", "", true))]
    expect(ids(events)).toEqual(["u", "turn:r", "a"])
  })

  it("keeps the id when a command follows the thoughts", () => {
    const thinking = [...START, put(2, thought("a"))]
    const working = [...thinking, put(3, command("b", "running"))]
    expect(live(thinking)).toBe("Pensando")
    expect(ids(thinking)).toEqual(ids(working))
  })

  it("says Pensando in the same row after a step that failed", () => {
    const events = [...START, put(2, command("a", "completed", 1))]
    expect(ids(events)).toEqual(["u", "turn:r", "a"])
    expect(live(events)).toBe("Pensando")
    expect(project(events)[2]).toMatchObject({ kind: "provider-work-group", failures: 1 })
  })

  it("does not think while it waits for the person", () => {
    const waiting = [...START, run("waiting")]
    expect(ids(waiting)).toEqual(["u", "turn:r"])
    const question = { ...ASK_REQUEST, runId: "r", status: "waiting" } as unknown as Fields
    expect(live([...START, put(2, question)])).toBeNull()
    const step = [...START, put(2, command("a", "completed", 1)), put(3, question)]
    expect(live(step)).toBeNull()
    expect(draw(step)).not.toContain("Pensando")
  })

  it("never shows two when a message is steered into a running command", () => {
    const steered = [...START, put(2, command("a", "running")), put(3, ask("s", "steer"))]
    expect(live(steered)).toBe("Ejecutando comando: cmd a")
    expect(ids(steered)).toEqual(["u", "turn:r", "a", "s"])
    const next = [...steered, put(4, command("b", "running"))]
    expect(live(next)).toBe("Ejecutando comando: cmd b")
    const done = [...steered, put(2, command("a", "completed", 0))]
    expect(ids(done)).toEqual(["u", "turn:r", "a", "s", "activity"])
  })

  it("starts under the message also after a handoff and an older turn", () => {
    const older = [
      run("completed", "old"),
      put(1, ask("o", "turn_start", "old")),
      put(2, { ...say("x", "Listo"), runId: "old" }),
    ]
    const handoff: Fields = {
      id: "h",
      type: "handoff",
      contextHandoffId: "h",
      fromProviderIds: ["claude"],
      toProviderId: "codex",
      strategy: "full_thread_summary",
    }
    const starting = [...older, run("starting"), put(3, handoff)]
    expect(ids(starting)).toEqual(["o", "turn:old", "x", "h", "turn:r", "activity"])
    expect(ids([...starting, put(4, ask())])).toEqual([
      "o",
      "turn:old",
      "x",
      "h",
      "u",
      "turn:r",
      "activity",
    ])
  })

  it("draws one line for a long command and one activity", () => {
    const long = { ...command("a", "running"), command: `echo ${"x".repeat(500)}\nls` }
    const html = draw([...START, put(2, long)])
    expect(html.match(/data-slot-name="activity"/g)).toHaveLength(1)
    expect(html).toContain("truncate")
    expect(html).toContain('role="timer"')
  })

  it("counts without being announced, also before the run exists", () => {
    expect(elapsedLabel(SENT, Date.parse(SENT) + 2_900)).toBe("2 s")
    expect(elapsedLabel(SENT, Date.parse(SENT) - 500)).toBe("0 s")
    expect(elapsedLabel(SENT, Date.parse(SENT) + 65_000)).toBe("1 m 5 s")
    const html = renderToStaticMarkup(createElement(WorkingRow, { since: SENT }))
    expect(html).toContain("Trabajando durante")
    expect(html).toContain("Pensando")
    expect(html).toContain('aria-live="off"')
  })
})

describe("the fold of a finished turn", () => {
  const folds = (events: readonly ProviderEvent[]) =>
    project(events).flatMap((row) => (row.kind === "provider-turn-header" ? [row.folds] : []))
  const turn = (items: readonly Fields[], status: RunStatus = "completed") => [
    ...START,
    ...items.map((fields, index) => put(index + 2, fields)),
    run(status),
  ]
  const LONG = "La campaña queda en tres piezas con su fecha y su texto. ".repeat(4)

  it("hides the steps and the notes, and opens at the row it marks", () => {
    const events = turn([
      say("n", "Voy a mirar."),
      command("a", "completed", 0),
      say("t", "Respuesta"),
    ])
    expect(folds(events)).toEqual([["n", "a"]])
    const closed = draw(events)
    expect(closed).toContain('aria-expanded="false"')
    expect(closed).toContain("Respuesta")
    expect(closed).not.toContain("Voy a mirar.")
    expect(closed).not.toContain("Ejecutó 1 comando")
    const open = draw(events, "a")
    expect(open).toMatch(/aria-expanded="true".*Voy a mirar\..*Ejecutó 1 comando.*Respuesta/s)
  })

  it("is a plain line without steps, and while the turn runs", () => {
    const plain = turn([say("t", "Hola")])
    expect(folds(plain)).toEqual([[]])
    expect(draw(plain)).not.toContain("aria-expanded")
    expect(folds(turn([command("a", "completed", 0), say("t", "Hola")], "running"))).toEqual([[]])
  })

  it("never hides what the person needs", () => {
    const compaction = (id: string): Fields => ({ id, type: "compaction", summary: id })
    const events = turn(
      [
        command("a", "completed", 0),
        compaction("c1"),
        ask("s", "steer"),
        { ...ASK_REQUEST, id: "q", runId: "r", status: "completed", answers: { tono: "Cálido" } },
        compaction("c2"),
        { id: "e", type: "error", failure: { class: "provider_error", message: "Falló" } },
        command("b", "completed", 0),
        say("t", LONG),
        command("late", "completed", 1),
      ],
      "failed",
    )
    expect(folds(events)).toEqual([["a", "c1", "b"]])
    expect(draw(events)).toContain("Falló")
  })

  it("keeps the replies that were an answer", () => {
    const answered = [
      say("n", "¿Qué tono?"),
      { ...ASK_REQUEST, id: "q", runId: "r", status: "completed", answers: { tono: "Cálido" } },
      command("a", "completed", 0),
      say("t", "Listo"),
    ]
    expect(folds(turn(answered))).toEqual([["a"]])
    const steered = (text: string) =>
      turn([say("n", text), ask("s", "steer"), command("a", "completed", 0), say("t", LONG)])
    expect(folds(steered(LONG))).toEqual([["a"]])
    expect(folds(steered("Un momento"))).toEqual([["n", "a"]])
    expect(folds(steered(`Voy a revisar ${"cada pieza ".repeat(12)}`))).toEqual([["n", "a"]])
    const signedOff = (text: string) =>
      turn([
        command("a", "completed", 0),
        say("n", text),
        command("b", "completed", 0),
        say("t", "Guardado."),
      ])
    expect(folds(signedOff(LONG.repeat(2)))).toEqual([["a", "b"]])
    expect(folds(signedOff(LONG))).toEqual([["a", "n", "b"]])
  })

  it("leaves a stopped turn open until a newer one starts", () => {
    const stopped = turn([command("a", "completed", 0), say("t", "A medias")], "interrupted")
    expect(folds(stopped)).toEqual([[]])
    const queued = [...stopped, run("queued", "r2")]
    expect(folds(queued)).toEqual([[]])
    const next = [...stopped, run("running", "r2"), put(9, ask("u2", "turn_start", "r2"))]
    expect(folds(next)).toEqual([["a"], []])
    expect(draw(next)).toContain("Detuviste")
  })
})

describe("the time of the messages", () => {
  const now = new Date(2026, 11, 23, 18, 0)
  const label = (...date: [number, number, number]) =>
    messageTimeLabel(new Date(...date, 9, 5).toISOString(), now)

  it("shows the time, and the date on another day", () => {
    expect(label(2026, 11, 23)).toBe("09:05")
    expect(label(2026, 11, 22)).toBe("ayer a las 09:05")
    expect(label(2026, 10, 3)).toBe("3/11 09:05")
    expect(label(2025, 10, 3)).toBe("3/11/2025 09:05")
    expect(messageTimeLabel("nope", now)).toBe("")
  })

  const times = (events: readonly ProviderEvent[]) =>
    renderToStaticMarkup(
      createElement(ProviderTimeline, { rows: projectProviderRows(reduceProviderEvents(events)) }),
    ).split("<time ").length - 1

  it("is on the message of the person and on the finished answer", () => {
    expect(times(STREAMING_TEXT_EVENTS)).toBe(1)
    expect(times(STREAMING_TEXT_DONE_EVENTS)).toBe(2)
  })

  it("shows nothing when the saved message has no time", () => {
    const untimed = STREAMING_TEXT_DONE_EVENTS.map((event) =>
      event.type === "item.upserted"
        ? { ...event, item: { ...event.item, startedAt: null } }
        : event,
    )
    expect(times(untimed)).toBe(0)
  })
})
