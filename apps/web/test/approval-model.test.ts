import type { ApprovalOption } from "@aivora/contracts"
import { describe, expect, it } from "vitest"

import {
  APPROVAL_PENDING_LABEL,
  approvalLabel,
  approvalTitle,
  FULL_ACCESS_EXPLANATIONS,
  FULL_ACCESS_LINK,
  needsScrollHint,
  optionLabel,
  outcomeLabel,
  responseForOption,
  SCROLL_HINT,
  splitOptions,
} from "../src/chat/approval-model"

const opt = (decision: ApprovalOption["decision"], label = ""): ApprovalOption => ({
  decision,
  label,
})

describe("approvalTitle and approvalLabel", () => {
  it("command", () => {
    expect(approvalTitle("command")).toBe("Aprobación de comando")
    expect(approvalLabel("command")).toBe("Comando")
  })
  it("file-change", () => {
    expect(approvalTitle("file-change")).toBe("Aprobación de cambio de archivo")
    expect(approvalLabel("file-change")).toBe("Cambio de archivo")
  })
  it("file-read", () => {
    expect(approvalTitle("file-read")).toBe("Aprobación de lectura de archivo")
    expect(approvalLabel("file-read")).toBe("Archivo a leer")
  })
  it("permission", () => {
    expect(approvalTitle("permission")).toBe("Aprobación de permiso de la app")
    expect(approvalLabel("permission")).toBe("Solicitud de permiso")
  })
  it("mcp-elicitation", () => {
    expect(approvalTitle("mcp-elicitation")).toBe("Solicitud de acceso a la app")
    expect(approvalLabel("mcp-elicitation")).toBe("Solicitud de acceso")
  })
  it("pending label", () => {
    expect(APPROVAL_PENDING_LABEL).toBe("Esperando aprobación")
  })
})

describe("splitOptions", () => {
  const options = [
    opt("cancel", "Cancel"),
    opt("decline", "Decline"),
    opt("acceptForSession", "Accept for session"),
    opt("accept", "Accept"),
  ]

  it("puts decline and accept as buttons and the rest in the menu in provider order", () => {
    const split = splitOptions(options)
    expect(split.decline?.decision).toBe("decline")
    expect(split.accept?.decision).toBe("accept")
    expect(split.more.map((o) => o.decision)).toEqual(["cancel", "acceptForSession"])
  })

  it("keeps acceptAlways in the menu after the other provider options", () => {
    const split = splitOptions([opt("acceptAlways"), opt("accept"), opt("cancel")])
    expect(split.decline).toBeNull()
    expect(split.more.map((o) => o.decision)).toEqual(["acceptAlways", "cancel"])
  })

  it("returns no buttons and no menu for an empty list", () => {
    expect(splitOptions([])).toEqual({ decline: null, accept: null, more: [] })
  })
})

describe("optionLabel: a label is default when empty or equal (case-insensitive) to the English default of its decision", () => {
  it("translates an empty label", () => {
    expect(optionLabel(opt("accept"))).toBe("Aprobar")
    expect(optionLabel(opt("decline", "  "))).toBe("Rechazar")
  })
  it("translates the English default labels", () => {
    expect(optionLabel(opt("accept", "Accept"))).toBe("Aprobar")
    expect(optionLabel(opt("decline", "decline"))).toBe("Rechazar")
    expect(optionLabel(opt("cancel", "Cancel"))).toBe("Cancelar")
    expect(optionLabel(opt("acceptForSession", "Accept for session"))).toBe(
      "Permitir siempre en esta sesión",
    )
    expect(optionLabel(opt("acceptAlways", "Always accept"))).toBe("Permitir siempre")
  })
  it("shows a provider label as-is", () => {
    expect(optionLabel(opt("acceptForSession", "Yes, this session"))).toBe("Yes, this session")
    expect(optionLabel(opt("accept", "Sí, adelante"))).toBe("Sí, adelante")
  })
  it("does not translate an English default attached to another decision", () => {
    expect(optionLabel(opt("decline", "Accept"))).toBe("Accept")
  })
})

describe("outcomeLabel", () => {
  it("maps each decision", () => {
    expect(outcomeLabel({ kind: "decision", decision: "accept" }, false)).toBe("Aprobado")
    expect(outcomeLabel({ kind: "decision", decision: "acceptForSession" }, false)).toBe(
      "Aprobado para la sesión",
    )
    expect(outcomeLabel({ kind: "decision", decision: "decline" }, false)).toBe("Rechazado")
    expect(outcomeLabel({ kind: "decision", decision: "cancel" }, false)).toBe("Cancelado")
  })
  it("maps a cancel response", () => {
    expect(outcomeLabel({ kind: "cancel" }, false)).toBe("Cancelado")
  })
  it("expiry wins", () => {
    expect(outcomeLabel(null, true)).toBe("Expirado")
    expect(outcomeLabel({ kind: "decision", decision: "accept" }, true)).toBe("Expirado")
  })
  it("has no outcome without response or expiry", () => {
    expect(outcomeLabel(null, false)).toBeNull()
  })
})

describe("responseForOption", () => {
  it.each(["accept", "acceptForSession", "decline", "cancel", "acceptAlways"] as const)(
    "%s submits exactly that decision",
    (decision) => {
      expect(responseForOption(opt(decision, "x"))).toEqual({ kind: "decision", decision })
    },
  )
})

describe("full access explanations", () => {
  it("has the exact text", () => {
    expect(FULL_ACCESS_LINK).toBe("¿Por qué me preguntan esto?")
    expect(FULL_ACCESS_EXPLANATIONS.ask_rule).toBe(
      "Acceso completo omite las aprobaciones, pero una regla de preguntar en la configuración propia del agente coincide con esta acción, así que sigue preguntando. Quita o acota esa regla para dejar de ver estas peticiones.",
    )
    expect(FULL_ACCESS_EXPLANATIONS.provider_check).toBe(
      "Acceso completo omite las aprobaciones, pero el agente aún se detiene en algunas comprobaciones de seguridad propias que ningún ajuste puede omitir, como un borrado cuya ruta no puede verificar.",
    )
  })
})

describe("needsScrollHint", () => {
  it("is false for short text", () => {
    expect(needsScrollHint("ls -la")).toBe(false)
  })
  it("is true for many lines", () => {
    expect(needsScrollHint(Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n"))).toBe(true)
  })
  it("is true for very long text", () => {
    expect(needsScrollHint("a".repeat(600))).toBe(true)
  })
  it("has the exact hint", () => {
    expect(SCROLL_HINT).toBe("Desplázate para leerlo completo.")
  })
})
