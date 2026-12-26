import type { ApprovalOption, ApprovalRequestItem } from "@aivora/contracts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { ApprovalCardView, selectOption } from "../src/chat/approval-card"
import { FULL_ACCESS_EXPLANATIONS } from "../src/chat/approval-model"
import {
  createRequestResponder,
  NOT_LIVE_MESSAGE,
  type RequestResponse,
  type ResponderState,
} from "../src/chat/use-request-responder"

const opt = (
  decision: ApprovalOption["decision"],
  label: string,
  warning?: string,
): ApprovalOption => (warning === undefined ? { decision, label } : { decision, label, warning })

const OPTIONS: readonly ApprovalOption[] = [
  opt("cancel", "Cancel"),
  opt("decline", "Decline"),
  opt("acceptForSession", "Accept for session"),
  opt("accept", "Accept"),
]

function item(overrides: Partial<ApprovalRequestItem> = {}): ApprovalRequestItem {
  return {
    type: "approval_request",
    id: "i1",
    runId: "r1",
    ordinal: 1,
    status: "waiting",
    startedAt: null,
    completedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    requestId: "req-1",
    requestKind: "command",
    prompt: "rm -rf build",
    reason: "Limpiar la carpeta de salida",
    options: OPTIONS,
    live: true,
    ...overrides,
  }
}

const IDLE: ResponderState & { readonly isResponding: boolean } = {
  phase: "idle",
  response: null,
  resolvedAt: null,
  error: null,
  isResponding: false,
}

function render(
  approval: ApprovalRequestItem,
  state: Partial<ResponderState & { isResponding: boolean }> = {},
  expired = false,
): string {
  return renderToStaticMarkup(
    createElement(ApprovalCardView, {
      item: approval,
      state: { ...IDLE, ...state },
      expired,
      onSelect: () => undefined,
    }),
  )
}

describe("ApprovalCardView idle", () => {
  const html = render(item())

  it("shows the pending state, title, label, prompt and reason", () => {
    expect(html).toContain("Esperando aprobación")
    expect(html).toContain("Aprobación de comando")
    expect(html).toContain("Comando")
    expect(html).toContain("rm -rf build")
    expect(html).toContain("Limpiar la carpeta de salida")
  })

  it("orders Rechazar, Aprobar, Más", () => {
    const decline = html.indexOf("Rechazar")
    const accept = html.indexOf("Aprobar")
    const more = html.indexOf('aria-label="Más opciones de aprobación"')
    expect(decline).toBeGreaterThan(-1)
    expect(accept).toBeGreaterThan(decline)
    expect(more).toBeGreaterThan(accept)
  })

  it("keeps the menu options out of the closed markup", () => {
    expect(html).not.toContain("Permitir siempre en esta sesión")
    expect(html).not.toContain(">Cancelar<")
  })

  it("has no Más trigger when every option is a button", () => {
    const only = render(item({ options: [opt("decline", ""), opt("accept", "")] }))
    expect(only).not.toContain("Más opciones de aprobación")
  })

  it("shows provider labels as-is on the buttons", () => {
    const custom = render(item({ options: [opt("accept", "Sí, ejecutar")] }))
    expect(custom).toContain("Sí, ejecutar")
    expect(custom).not.toContain("Aprobar")
  })

  it("does not show a scroll hint for short text", () => {
    expect(html).not.toContain("Desplázate para leerlo completo.")
  })

  it("shows the scroll hint for long text", () => {
    expect(render(item({ prompt: "x".repeat(900) }))).toContain("Desplázate para leerlo completo.")
  })

  it("renders non-command prompts through the markdown renderer", () => {
    const html2 = render(item({ requestKind: "file-read", prompt: "/etc/hosts" }))
    expect(html2).toContain("Aprobación de lectura de archivo")
    expect(html2).toContain("Archivo a leer")
    expect(html2).toContain("/etc/hosts")
  })
})

describe("ApprovalCardView responding", () => {
  it("disables the buttons and the Más trigger", () => {
    const html = render(item(), { phase: "responding", isResponding: true })
    const buttons = html.match(/<button[^>]*>/g) ?? []
    expect(buttons.length).toBe(3)
    for (const button of buttons) expect(button).toMatch(/\sdisabled(=""|\s|>)/)
    const idle = render(item()).match(/<button[^>]*>/g) ?? []
    for (const button of idle) expect(button).not.toMatch(/\sdisabled(=""|\s|>)/)
  })
})

describe("ApprovalCardView warning", () => {
  const html = render(
    item({ options: [opt("decline", ""), opt("accept", "", "Borra archivos para siempre")] }),
  )

  it("shows the triangle and the warning as accessible description", () => {
    expect(html).toContain("Borra archivos para siempre")
    expect(html).toContain("lucide-triangle-alert")
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)
    expect(describedBy).not.toBeNull()
    expect(html).toContain(`id="${describedBy?.[1]}"`)
  })
})

describe("ApprovalCardView fullAccessOverride", () => {
  it("shows the link when ask_rule applies", () => {
    const html = render(item({ fullAccessOverride: "ask_rule" }))
    expect(html).toContain("¿Por qué me preguntan esto?")
    expect(FULL_ACCESS_EXPLANATIONS.ask_rule.length).toBeGreaterThan(0)
  })
  it("shows the link when provider_check applies", () => {
    expect(render(item({ fullAccessOverride: "provider_check" }))).toContain(
      "¿Por qué me preguntan esto?",
    )
  })
  it("omits the link otherwise", () => {
    expect(render(item())).not.toContain("¿Por qué me preguntan esto?")
  })
})

describe("ApprovalCardView not live", () => {
  const state = { phase: "not_live" as const, error: NOT_LIVE_MESSAGE }

  it("shows the message and removes the options when the responder reports it", () => {
    const html = render(item(), state)
    expect(html).toContain(NOT_LIVE_MESSAGE)
    expect(html).not.toContain("<button")
    expect(html).not.toContain("Rechazar")
  })

  it("paints the message directly for live=false", () => {
    const html = render(item({ live: false }), state)
    expect(html).toContain(NOT_LIVE_MESSAGE)
    expect(html).not.toContain("<button")
  })
})

describe("ApprovalCardView resolved", () => {
  const at = new Date(2026, 0, 1, 14, 5).getTime()

  it.each([
    [{ kind: "decision", decision: "accept" }, "Aprobado"],
    [{ kind: "decision", decision: "acceptForSession" }, "Aprobado para la sesión"],
    [{ kind: "decision", decision: "decline" }, "Rechazado"],
    [{ kind: "decision", decision: "cancel" }, "Cancelado"],
  ] as const)("shows the outcome %j as %s with the time and no options", (response, label) => {
    const html = render(item(), { phase: "resolved", response, resolvedAt: at })
    expect(html).toContain(label)
    expect(html).toMatch(/\d{1,2}:\d{2}/)
    expect(html).not.toContain("<button")
    expect(html).not.toContain("Esperando aprobación")
  })

  it("shows Expirado when expired", () => {
    const html = render(item(), {}, true)
    expect(html).toContain("Expirado")
    expect(html).not.toContain("<button")
  })

  it("shows no error for an already resolved request", () => {
    const html = render(item(), {
      phase: "resolved",
      response: { kind: "decision", decision: "accept" },
      resolvedAt: at,
    })
    expect(html).not.toContain("No se pudo")
  })
})

describe("ApprovalCardView send failure", () => {
  it("keeps the options and shows the error", () => {
    const html = render(item(), { error: "No se pudo enviar la respuesta." })
    expect(html).toContain("No se pudo enviar la respuesta.")
    expect(html).toContain("Rechazar")
  })
})

describe("selectOption", () => {
  const cases = ["accept", "acceptForSession", "decline", "cancel"] as const

  for (const decision of cases) {
    it(`submits exactly the ${decision} decision`, async () => {
      const respond = vi.fn(async () => ({ ok: true }) as const)
      const responder = createRequestResponder({ requestId: "req-1", respond })
      const option = OPTIONS.find((o) => o.decision === decision) as ApprovalOption
      await selectOption(responder.submit, option)
      expect(respond).toHaveBeenCalledTimes(1)
      expect(respond).toHaveBeenCalledWith("req-1", {
        kind: "decision",
        decision,
      } satisfies RequestResponse)
    })
  }

  it("does not send a second response while the first is in flight", async () => {
    let release: () => void = () => undefined
    const respond = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          release = () => resolve({ ok: true })
        }),
    )
    const responder = createRequestResponder({ requestId: "req-1", respond })
    const first = selectOption(responder.submit, OPTIONS[3] as ApprovalOption)
    await selectOption(responder.submit, OPTIONS[1] as ApprovalOption)
    release()
    await first
    expect(respond).toHaveBeenCalledTimes(1)
  })
})
