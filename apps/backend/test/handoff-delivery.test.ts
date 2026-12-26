import { describe, expect, it } from "vitest"
import {
  armRecovery,
  BACKGROUND_DEST_MESSAGE,
  BACKGROUND_SOURCE_MESSAGE,
  beginDelivery,
  completeDeferred,
  completeDelivery,
  deferDelivery,
  emptyDelivery,
  filterUndelivered,
  isMethodNotFound,
  isSlashCommandMessage,
  markPendingUncertain,
  prepareMessage,
  resetDelivery,
  rollbackDelivery,
  UNCERTAIN_MESSAGE,
  withInlineContext,
} from "../src/session/handoff-delivery.ts"

const plan = {
  contextHandoffId: "handoff-1",
  selectedIds: ["a", "b"],
  omittedIds: ["c"],
  contextText: "CONTEXT",
  coveredTo: 3,
}

describe("exact failure texts", () => {
  it("keeps the point 9 messages verbatim", () => {
    expect(BACKGROUND_SOURCE_MESSAGE).toBe(
      "El proveedor anterior sigue ejecutando agentes o comandos en segundo plano y cambiar los terminaría. Espera a que terminen o pulsa Detener, y vuelve a enviar el mensaje.",
    )
    expect(BACKGROUND_DEST_MESSAGE).toBe(
      "El proveedor de destino aún tiene trabajo en segundo plano. Espera a que termine o deténlo antes de reintentar el traspaso.",
    )
    expect(UNCERTAIN_MESSAGE).toBe(
      "No se pudo confirmar si el historial de la conversación llegó al proveedor. Reintenta el turno para recuperar la sesión.",
    )
    expect(prepareMessage(7)).toBe(
      "No se pudo preparar el traspaso de contexto del run 7 del hilo.",
    )
  })
})

describe("delivery states", () => {
  it("persists pending before delivery and accumulates delivered ids on completion", () => {
    const record = emptyDelivery("codex:instance:codex", "codex", "codex")
    beginDelivery(record, plan)
    expect(record.state).toBe("pending")
    expect(record.pendingItemIds).toEqual(["a", "b"])
    completeDelivery(record, "injected")
    expect(record.state).toBe("injected")
    expect(record.deliveredItemIds).toEqual(["a", "b"])
    expect(record.omittedItemIds).toEqual(["c"])
    expect(record.pendingItemIds).toBeUndefined()
    beginDelivery(record, {
      ...plan,
      contextHandoffId: "handoff-2",
      selectedIds: ["b", "d"],
      omittedIds: [],
    })
    completeDelivery(record, "inline")
    expect(record.deliveredItemIds).toEqual(["a", "b", "d"])
  })

  it("rolls back to not-sent when the prompt was rejected before consumption", () => {
    const record = emptyDelivery("claude:instance:claude", "claude")
    record.deliveredItemIds = ["a"]
    beginDelivery(record, plan)
    rollbackDelivery(record)
    expect(record.state).toBeUndefined()
    expect(record.pendingItemIds).toBeUndefined()
    expect(record.deliveredItemIds).toEqual(["a"])
  })

  it("keeps an uncertain pending delivery and arms recovery", () => {
    const record = emptyDelivery("codex:instance:codex", "codex")
    beginDelivery(record, plan)
    markPendingUncertain(record)
    expect(record.state).toBe("pending")
    expect(record.pendingItemIds).toEqual(["a", "b"])
    armRecovery(record)
    expect(record.recoveryArmed).toBe(true)
    resetDelivery(record)
    expect(record.state).toBeUndefined()
    expect(record.deliveredItemIds).toEqual([])
    expect(record.recoveryArmed).toBe(false)
  })

  it("defers the inline context and completes it later", () => {
    const record = emptyDelivery("claude:instance:claude", "claude")
    deferDelivery(record, plan)
    expect(record.deferredContext).toBe("CONTEXT")
    expect(record.deferredCoveredTo).toBe(3)
    completeDeferred(record)
    expect(record.state).toBe("inline")
    expect(record.deliveredItemIds).toEqual(["a", "b"])
    expect(record.deferredContext).toBeUndefined()
  })

  it("does not redeliver items already delivered to the native thread", () => {
    const messages = [{ itemId: "a" }, { itemId: "b" }, { itemId: "c" }]
    expect(filterUndelivered(messages, ["b"])).toEqual([{ itemId: "a" }, { itemId: "c" }])
  })
})

describe("inline formatting and slash detection", () => {
  it("formats the inline prompt as context, blank line, User message:, text", () => {
    expect(withInlineContext("CTX", "hola")).toBe("CTX\n\nUser message:\nhola")
  })

  it("treats slash commands as commands but paths as prompts", () => {
    expect(isSlashCommandMessage("/compacta")).toBe(true)
    expect(isSlashCommandMessage("/compacta ahora")).toBe(true)
    expect(isSlashCommandMessage("/ruta/otra")).toBe(false)
    expect(isSlashCommandMessage("hola /compacta")).toBe(false)
    expect(isSlashCommandMessage("normal")).toBe(false)
  })

  it("detects the JSON-RPC method-not-found code", () => {
    expect(isMethodNotFound(Object.assign(new Error("nope"), { code: -32601 }))).toBe(true)
    expect(isMethodNotFound(Object.assign(new Error("nope"), { code: -32000 }))).toBe(false)
    expect(isMethodNotFound(new Error("x"))).toBe(false)
  })
})
