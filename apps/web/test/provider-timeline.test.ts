import type { ItemStatus, ProviderEvent, UserInputAnswers } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { projectProviderRows } from "../src/chat/provider-rows"
import { reduceProviderEvents } from "../src/chat/provider-state"
import { ProviderTimeline, QUESTION_CLOSED_MESSAGE } from "../src/chat/timeline/provider-timeline"
import { ASK_REQUEST } from "./ask-fixture"
import {
  APPROVAL_EVENTS,
  COMMAND_EVENTS,
  INTERRUPTED_EVENTS,
  NOTICE_EVENTS,
  PLAN_EVENTS,
  STEER_EVENTS,
  STREAMING_TEXT_DONE_EVENTS,
  STREAMING_TEXT_EVENTS,
  THINKING_EVENTS,
  THOUGHT_TWICE_EVENTS,
  WORK_GROUP_EVENTS,
} from "./provider-events-fixture"

function render(events: readonly ProviderEvent[], markedRowId?: string): string {
  const rows = projectProviderRows(reduceProviderEvents(events))
  return renderToStaticMarkup(createElement(ProviderTimeline, { rows, markedRowId }))
}

describe("ProviderTimeline", () => {
  it("draws an approval request as an approval card", () => {
    const html = render(APPROVAL_EVENTS)
    expect(html).toContain("Aprobación de comando")
    expect(html).toContain("pnpm install")
    expect(html).toContain("Rechazar")
    expect(html).toContain("Aprobar")
  })

  it("leaves a waiting question to the composer and draws its answer and its closing", () => {
    const question = (status: ItemStatus, answers?: UserInputAnswers) =>
      render([
        {
          seq: 1,
          type: "item.upserted",
          item: { ...ASK_REQUEST, status, ...(answers === undefined ? {} : { answers }) },
        },
      ])
    expect(question("waiting")).not.toContain(ASK_REQUEST.questions[0]?.question)
    const answered = question("completed", { [ASK_REQUEST.questions[0]?.id ?? ""]: "Reels" })
    expect(answered).toContain("Respondiste:")
    expect(answered).toContain("Reels")
    const closed = question("cancelled")
    expect(closed).toContain(QUESTION_CLOSED_MESSAGE)
    expect(closed).toContain(ASK_REQUEST.questions[0]?.question)
  })

  it("draws the todo list and the proposed plan card", () => {
    const html = render(PLAN_EVENTS)
    expect(html).toContain("Escribir la tarjeta")
    expect(html).toContain("Plan")
    expect(html).toContain("Leer el issue")
  })

  it("shows the cursor only while the text streams", () => {
    const streaming = render(STREAMING_TEXT_EVENTS)
    expect(streaming).toContain('data-slot-name="cursor"')
    const done = render(STREAMING_TEXT_DONE_EVENTS)
    expect(done).toContain("Uno, dos, tres.")
    expect(done).not.toContain('data-slot-name="cursor"')
  })

  it("labels reasoning blocks", () => {
    expect(render(THINKING_EVENTS)).toContain("Pensando")
    expect(render(THOUGHT_TWICE_EVENTS)).toContain("Pensó (×2)")
  })

  it("folds the work while it runs and after it fails, and says so", () => {
    const ended: ProviderEvent = {
      seq: COMMAND_EVENTS.length + 1,
      type: "run.updated",
      run: { id: "run-1", status: "completed", updatedAt: "2026-01-01T10:00:09.000Z" },
    }
    const failed = render([...COMMAND_EVENTS, ended], "c1")
    expect(failed).toContain("Ejecutó 3 comandos")
    expect(failed).toContain("1 fallo")
    expect(failed).not.toContain('data-slot-name="command"')
    const running = render(COMMAND_EVENTS.slice(0, 2))
    expect(running).toContain("Ejecutando comando: pnpm test")
    expect(running).toContain('data-slot-name="activity"')
    expect(running).not.toContain('data-slot-name="command"')
  })

  it("draws every attachment, also with the same name, and the old ones without an id", () => {
    const image = { name: "image.png", mimeType: "image/png" }
    const html = render([
      {
        seq: 1,
        type: "item.upserted",
        item: {
          id: "u1",
          runId: "run-1",
          ordinal: 1,
          status: "completed",
          startedAt: null,
          completedAt: null,
          updatedAt: "2026-12-23T10:00:00.000Z",
          type: "user_message",
          text: "Mira",
          inputIntent: "turn_start",
          attachments: [
            { ...image, id: "a".repeat(64) },
            { ...image, id: "b".repeat(64) },
            image,
            { name: "guia.pdf", mimeType: "application/pdf" },
          ],
        },
      },
    ])
    expect(html.match(/role="status"/g)).toHaveLength(2)
    expect(html.match(/data-slot-name="attachment"/g)).toHaveLength(2)
    expect(html).toContain("guia.pdf")
  })

  it("folds a finished work group under the turn header and its summary", () => {
    expect(render(WORK_GROUP_EVENTS)).not.toContain("Leyó 2 archivos")
    const html = render(WORK_GROUP_EVENTS, "t1")
    expect(html).toContain("Leyó 2 archivos, cambió 1 archivo y ejecutó 1 comando")
    expect(html).not.toContain('data-slot-name="file-change"')
    expect(html).toContain("Trabajó durante 1 m 5 s")
    expect(render(INTERRUPTED_EVENTS)).toContain("Detuviste tras 12 s")
  })

  it("marks a steered message", () => {
    const html = render(STEER_EVENTS)
    expect(html.match(/Mensaje dirigido/g)).toHaveLength(1)
  })

  it("shows notices and retries", () => {
    const html = render(NOTICE_EVENTS)
    expect(html).toContain("Contexto casi lleno")
    expect(html).toContain("Reintento 2 de 5")
    expect(html).toContain("Reintento 3")
  })
})
