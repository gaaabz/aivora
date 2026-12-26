import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { LISTENING, sourceOf, withFrame } from "../src/chat/live-session"
import { MessageListView } from "../src/chat/messages"
import {
  type AgentChatMessage,
  type ChatMessage,
  messagesFromRows,
  workStep,
} from "../src/chat/messages-model"
import type { ChatRow } from "../src/chat/model/rows"
import { WorkSteps } from "../src/chat/work-steps"
import { SESSION_UPDATES } from "./session-fixture"

function render(messages: readonly ChatMessage[]): string {
  return renderToStaticMarkup(createElement(MessageListView, { messages }))
}

function agentOf(messages: readonly ChatMessage[], index: number): AgentChatMessage {
  const message = messages[index]
  if (message?.kind !== "agent") throw new Error(`message ${index} is not an agent message`)
  return message
}

const user: ChatRow = { kind: "user-message", id: "u", text: "Hola" }
const answer: ChatRow = { kind: "assistant-message", id: "a", text: "Listo.", state: "complete" }

const toolRow = (state: "started" | "updated" | "completed" | "failed" | "cancelled"): ChatRow => ({
  kind: "tool-call",
  id: "tool-call:t1",
  toolCallId: "t1",
  title: "Leer apps/web/src/main.tsx",
  toolKind: "read",
  state,
  output: state === "completed" ? "main.tsx monta App." : null,
  fileChange: null,
})

describe("work steps from ACP rows", () => {
  it("shows a live tool call as a step with its status", () => {
    const expected: Record<string, string> = {
      started: "Pendiente",
      updated: "En curso",
      completed: "Completado",
      failed: "Falló",
      cancelled: "Cancelado",
    }
    for (const [state, label] of Object.entries(expected)) {
      const messages = messagesFromRows([
        user,
        toolRow(state as "started" | "updated" | "completed" | "failed" | "cancelled"),
      ])
      const agent = agentOf(messages, 1)
      expect(agent.steps).toHaveLength(1)
      expect(agent.steps[0]).toMatchObject({ kind: "tool", text: "Leer apps/web/src/main.tsx" })
      const html = renderToStaticMarkup(
        createElement(WorkSteps, { message: agent, expandDetails: true }),
      )
      expect(html).toContain("Leer apps/web/src/main.tsx")
      expect(html).toContain(`data-state="${state}"`)
      expect(html).toContain(label)
    }
  })

  it("keeps the tool output as the step detail", () => {
    const [, agent] = messagesFromRows([user, toolRow("completed")])
    expect(agent).toMatchObject({
      kind: "agent",
      steps: [{ kind: "tool", state: "completed", detail: ["main.tsx monta App."] }],
    })
  })

  it("turns reasoning into a thought step whose detail is its paragraphs", () => {
    const messages = messagesFromRows([
      user,
      {
        kind: "reasoning",
        id: "r",
        text: "Necesito la guía de marca.\nLuego busco las piezas.\n\nEn LinkedIn no uso emojis.",
        state: "complete",
      },
      answer,
    ])
    expect(messages.map((message) => message.kind)).toEqual(["user", "agent"])
    expect(agentOf(messages, 1).steps).toEqual([
      {
        kind: "thought",
        text: "Necesito la guía de marca.",
        strong: false,
        state: null,
        detail: [
          "Necesito la guía de marca.\nLuego busco las piezas.",
          "En LinkedIn no uso emojis.",
        ],
      },
    ])
  })

  it("marks a streaming thought as in progress", () => {
    const [, agent] = messagesFromRows([
      user,
      { kind: "reasoning", id: "r", text: "Pensando", state: "streaming" },
    ])
    expect(agent).toMatchObject({ kind: "agent", steps: [{ kind: "thought", state: "updated" }] })
  })

  it("turns a command into a cmd step with its output and exit code", () => {
    const [, agent] = messagesFromRows([
      user,
      {
        kind: "command",
        id: "c",
        terminalId: "term",
        command: "pnpm build",
        cwd: null,
        output: "done in 1.84s\n",
        exitCode: 0,
        signal: null,
        state: "completed",
      },
    ])
    expect(agent).toMatchObject({
      kind: "agent",
      steps: [
        {
          kind: "cmd",
          text: "pnpm build",
          state: "completed",
          detail: ["done in 1.84s", "Código de salida 0"],
        },
      ],
    })
  })

  it("turns a plan into a plan step and skips an empty plan", () => {
    const [, agent] = messagesFromRows([
      user,
      {
        kind: "plan",
        id: "p",
        planId: "p",
        entries: [
          { content: "Medir el arranque", priority: "high", status: "completed" },
          { content: "Anotar el hallazgo", priority: "low", status: "in_progress" },
          { content: "Cerrar", priority: "low", status: "pending" },
        ],
      },
    ])
    expect(agent).toMatchObject({
      kind: "agent",
      steps: [
        {
          kind: "plan",
          text: "Plan de 3 pasos",
          detail: [
            "Medir el arranque · completado",
            "Anotar el hallazgo · en curso",
            "Cerrar · pendiente",
          ],
        },
      ],
    })
    expect(
      messagesFromRows([user, { kind: "plan", id: "p", planId: "p", entries: [] }]).map(
        (message) => message.kind,
      ),
    ).toEqual(["user", "typing"])
  })

  it("groups the work before an answer into that answer's message, in order", () => {
    const messages = messagesFromRows([
      user,
      { kind: "reasoning", id: "r", text: "Pienso", state: "complete" },
      toolRow("completed"),
      answer,
    ])
    expect(messages.map((message) => message.kind)).toEqual(["user", "agent"])
    const agent = agentOf(messages, 1)
    expect(agent.text).toBe("Listo.")
    expect(agent.steps.map((step) => step.kind)).toEqual(["thought", "tool"])
    expect(agent.work).toBe("Trabajó en 2 pasos")
    expect(agent.workOpen).toBe(false)
  })

  it("shows work with no answer yet as an open, working group instead of the typing line", () => {
    const messages = messagesFromRows([user, toolRow("updated")])
    expect(messages.map((message) => message.kind)).toEqual(["user", "agent"])
    const agent = agentOf(messages, 1)
    expect(agent.text).toBe("")
    expect(agent.work).toBe("Trabajando…")
    expect(agent.workOpen).toBe(true)
    const html = render(messages)
    expect(html).toContain("Trabajando…")
    expect(html).not.toContain('data-slot-name="typing"')
  })

  it("keeps work done after an answer in its own message, before the next user turn", () => {
    const messages = messagesFromRows([user, answer, toolRow("completed"), { ...user, id: "u2" }])
    expect(messages.map((message) => message.kind)).toEqual([
      "user",
      "agent",
      "agent",
      "user",
      "typing",
    ])
    expect(agentOf(messages, 1).steps).toEqual([])
    expect(agentOf(messages, 2).steps).toHaveLength(1)
  })

  it("still draws no notice or error rows", () => {
    const html = render(
      messagesFromRows([
        user,
        { kind: "notice", id: "n", severity: "warning", title: "aviso", description: null },
        { kind: "error", id: "e", code: null, message: "fallo" },
        answer,
      ]),
    )
    expect(html).not.toContain("aviso")
    expect(html).not.toContain("fallo")
    expect(html).not.toContain("Trabajó")
  })

  it("maps the frozen ACP session onto the answers it belongs to", () => {
    const rows = sourceOf(
      SESSION_UPDATES.map((n, index) => ({
        type: "event" as const,
        sequence: index + 1,
        event: { jsonrpc: "2.0" as const, method: n.method, params: n.params },
      })).reduce(withFrame, LISTENING),
    ).rows
    const agents = messagesFromRows(rows).filter(
      (message): message is AgentChatMessage => message.kind === "agent",
    )
    expect(agents.map((agent) => agent.steps.map((step) => step.kind))).toEqual([
      ["thought"],
      ["tool", "cmd", "plan", "tool"],
      [],
    ])
  })
})

describe("WorkSteps view", () => {
  const worked: AgentChatMessage = {
    kind: "agent",
    id: "a1",
    text: "Listo. Preparé las piezas.",
    streaming: false,
    work: "Trabajó 1 min 12 s",
    workOpen: true,
    steps: [
      workStep("thought", "Necesito la guía de marca", { detail: ["Primero reviso el tono."] }),
      workStep("para", "Voy a leer la guía."),
      workStep("tool", "Leyó 3 archivos"),
      workStep("zap", "Habilidades cargadas: Carruseles", { strong: true }),
      workStep("cmd", "pnpm build"),
    ],
  }

  it("renders the open group before the answer text, with Lucide icons", () => {
    const html = render([worked])
    const positions = [worked.work ?? "", "Voy a leer la guía.", worked.text].map((text) =>
      html.indexOf(text),
    )
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((x, y) => x - y))
    for (const { text } of worked.steps) expect(html).toContain(text)
    for (const icon of ["lucide-wrench", "lucide-zap", "lucide-brain", "lucide-terminal"]) {
      expect(html).toContain(icon)
    }
  })

  it("renders a collapsed group as its label only", () => {
    const html = render([{ ...worked, workOpen: false }])
    expect(html).toContain("Trabajó 1 min 12 s")
    expect(html).not.toContain("Leyó 3 archivos")
    expect(html).toContain(worked.text)
  })

  it("keeps a step's detail hidden until it is expanded", () => {
    const closed = renderToStaticMarkup(createElement(WorkSteps, { message: worked }))
    expect(closed).toContain("Necesito la guía de marca")
    expect(closed).not.toContain("Primero reviso el tono.")
    const open = renderToStaticMarkup(
      createElement(WorkSteps, { message: worked, expandDetails: true }),
    )
    expect(open).toContain("Primero reviso el tono.")
  })

  it("shows a live command's output when expanded", () => {
    const [, agent] = messagesFromRows([
      user,
      {
        kind: "command",
        id: "c",
        terminalId: "term",
        command: "pnpm build",
        cwd: null,
        output: "done in 1.84s\n",
        exitCode: 0,
        signal: null,
        state: "completed",
      },
    ])
    const html = renderToStaticMarkup(
      createElement(WorkSteps, { message: agent as AgentChatMessage, expandDetails: true }),
    )
    expect(html).toContain("done in 1.84s")
    expect(html).toContain("Código de salida 0")
    expect(html).toContain("Completado")
  })
})
