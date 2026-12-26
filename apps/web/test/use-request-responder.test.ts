import { describe, expect, it } from "vitest"
import {
  createRequestResponder,
  NOT_LIVE_MESSAGE,
  type RequestResponse,
  type RespondResult,
} from "../src/chat/use-request-responder"

function deferred(): {
  promise: Promise<RespondResult>
  resolve: (result: RespondResult) => void
} {
  let resolve: (result: RespondResult) => void = () => undefined
  const promise = new Promise<RespondResult>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("createRequestResponder", () => {
  it("sends the response for the request and resolves with its time", async () => {
    const calls: Array<[string, RequestResponse]> = []
    const responder = createRequestResponder({
      requestId: "req-1",
      respond: async (requestId, response) => {
        calls.push([requestId, response])
        return { ok: true }
      },
      now: () => 42,
    })
    expect(await responder.submit({ kind: "decision", decision: "accept" })).toBe(true)
    expect(calls).toEqual([["req-1", { kind: "decision", decision: "accept" }]])
    expect(responder.getState()).toEqual({
      phase: "resolved",
      response: { kind: "decision", decision: "accept" },
      resolvedAt: 42,
      error: null,
    })
  })

  it("is responding while the send is in flight and ignores a second submit", async () => {
    const pending = deferred()
    let count = 0
    const responder = createRequestResponder({
      requestId: "req-1",
      respond: () => {
        count += 1
        return pending.promise
      },
    })
    const first = responder.submit({ kind: "decision", decision: "decline" })
    expect(responder.getState().phase).toBe("responding")
    expect(await responder.submit({ kind: "decision", decision: "accept" })).toBe(false)
    pending.resolve({ ok: true })
    expect(await first).toBe(true)
    expect(count).toBe(1)
    expect(responder.getState().response).toEqual({ kind: "decision", decision: "decline" })
  })

  it("maps request_not_live to the not-live message and stops answering", async () => {
    const responder = createRequestResponder({
      requestId: "req-1",
      respond: async () => ({ ok: false, error: "request_not_live" }),
    })
    expect(await responder.submit({ kind: "cancel" })).toBe(false)
    expect(responder.getState()).toMatchObject({ phase: "not_live", error: NOT_LIVE_MESSAGE })
    expect(NOT_LIVE_MESSAGE).toBe(
      "El proceso del proveedor ya no existe. Interrumpe o reinicia la ejecución para responder.",
    )
    expect(await responder.submit({ kind: "cancel" })).toBe(false)
  })

  it("treats already_resolved as resolved without an error", async () => {
    const responder = createRequestResponder({
      requestId: "req-1",
      respond: async () => ({ ok: false, error: "already_resolved" }),
      now: () => 7,
    })
    expect(await responder.submit({ kind: "answers", answers: { q: "a" } })).toBe(true)
    expect(responder.getState()).toEqual({
      phase: "resolved",
      response: { kind: "answers", answers: { q: "a" } },
      resolvedAt: 7,
      error: null,
    })
  })

  it("returns to idle with an error when the send fails, so it can be retried", async () => {
    let attempt = 0
    const responder = createRequestResponder({
      requestId: "req-1",
      respond: async () => {
        attempt += 1
        if (attempt === 1) throw new Error("boom")
        return { ok: true }
      },
    })
    expect(await responder.submit({ kind: "decision", decision: "accept" })).toBe(false)
    expect(responder.getState()).toMatchObject({
      phase: "idle",
      error: "No se pudo enviar la respuesta.",
    })
    expect(await responder.submit({ kind: "decision", decision: "accept" })).toBe(true)
    expect(responder.getState().phase).toBe("resolved")
  })

  it("starts not live when the request is no longer live", async () => {
    let count = 0
    const responder = createRequestResponder({
      requestId: "req-1",
      live: false,
      respond: async () => {
        count += 1
        return { ok: true }
      },
    })
    expect(responder.getState()).toMatchObject({ phase: "not_live", error: NOT_LIVE_MESSAGE })
    expect(await responder.submit({ kind: "decision", decision: "accept" })).toBe(false)
    expect(count).toBe(0)
  })

  it("notifies listeners on every state change", async () => {
    const phases: string[] = []
    const responder = createRequestResponder({
      requestId: "req-1",
      respond: async () => ({ ok: true }),
    })
    responder.subscribe(() => phases.push(responder.getState().phase))
    await responder.submit({ kind: "decision", decision: "accept" })
    expect(phases).toEqual(["responding", "resolved"])
  })
})
