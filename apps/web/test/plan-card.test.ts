import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { PlanCard, TodoListCard } from "../src/chat/plan-card"
import { PLAN_PREVIEW_LINES } from "../src/chat/plan-model"

const long = Array.from({ length: PLAN_PREVIEW_LINES + 4 }, (_, index) => `Paso ${index + 1}`).join(
  "\n\n",
)

function plan(markdown: string, streaming = false): string {
  return renderToStaticMarkup(createElement(PlanCard, { markdown, streaming }))
}

describe("PlanCard", () => {
  it("titles the card and renders the markdown", () => {
    const html = plan("# Mi plan\n\nHacer **algo**")
    expect(html).toContain("Plan")
    expect(html).toContain("Mi plan")
    expect(html).toContain(">algo<")
  })

  it("starts collapsed with the expand button when long", () => {
    const html = plan(long)
    expect(html).toContain("Expandir plan")
    expect(html).not.toContain("Contraer plan")
  })

  it("omits the toggle when short", () => {
    const html = plan("# Corto")
    expect(html).not.toContain("Expandir plan")
    expect(html).not.toContain("Contraer plan")
  })

  it("exposes the plan actions menu", () => {
    const html = plan("# Plan")
    expect(html).toContain("Acciones del plan")
    expect(html).not.toContain("Guardar en el espacio de trabajo")
  })

  it("shows the streaming indicator only while streaming", () => {
    expect(plan("# Plan", true)).toContain('data-streaming="true"')
    expect(plan("# Plan", false)).not.toContain('data-streaming="true"')
  })
})

describe("TodoListCard", () => {
  it("shows each step with its status", () => {
    const html = renderToStaticMarkup(
      createElement(TodoListCard, {
        steps: [
          { text: "Leer el brief", status: "completed" },
          { text: "Escribir copys", status: "running" },
          { text: "Revisar", status: "pending" },
        ],
      }),
    )
    expect(html).toContain("Leer el brief")
    expect(html).toContain("Escribir copys")
    expect(html).toContain("Revisar")
    expect(html).toContain("Completado")
    expect(html).toContain("En curso")
    expect(html).toContain("Pendiente")
  })
})
