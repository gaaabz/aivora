import type { ApprovalRequestItem, TurnItem } from "@aivora/contracts"
import { parseProviderEvent } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import type { ProviderEventBody } from "../src/providers/adapter.ts"
import { RequestBroker, RequestError } from "../src/providers/request-broker.ts"

function approvalItem(id: string): ApprovalRequestItem {
  return {
    id,
    runId: "r1",
    ordinal: 1,
    status: "waiting",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    type: "approval_request",
    requestId: id,
    requestKind: "command",
    prompt: "ls",
    reason: null,
    options: [{ decision: "accept", label: "Approve" }],
    live: true,
  }
}

function setup() {
  const emitted: { threadId: string; body: ProviderEventBody }[] = []
  const broker = new RequestBroker(() => "2026-01-01T00:00:01.000Z")
  const open = (id: string, threadId = "t1", provider: "claude" | "codex" = "claude") =>
    broker.open({
      threadId,
      provider,
      item: approvalItem(id),
      emit: (body) => emitted.push({ threadId, body }),
    })
  return { broker, emitted, open }
}

function items(emitted: readonly { body: ProviderEventBody }[]): TurnItem[] {
  return emitted.flatMap(({ body }) => (body.type === "item.upserted" ? [body.item] : []))
}

function resolutions(emitted: readonly { body: ProviderEventBody }[]) {
  return emitted.flatMap(({ body }) => (body.type === "request.resolved" ? [body] : []))
}

function errorCode(fn: () => void): string | undefined {
  try {
    fn()
  } catch (error) {
    return error instanceof RequestError ? error.code : "other"
  }
  return undefined
}

describe("request broker", () => {
  it("publishes the waiting item on open and resolves the pending promise with the response", async () => {
    const { broker, emitted, open } = setup()
    const request = open("q1")
    expect(items(emitted)).toEqual([expect.objectContaining({ id: "q1", status: "waiting" })])
    expect(broker.state("q1")).toBe("pending")
    broker.respond("q1", { decision: "accept" })
    await expect(request.outcome).resolves.toEqual({
      kind: "resolved",
      response: { decision: "accept" },
    })
    expect(broker.state("q1")).toBe("resolved")
    const last = items(emitted).at(-1) as ApprovalRequestItem
    expect(last).toMatchObject({ status: "completed", live: false })
    expect(resolutions(emitted)).toEqual([
      { type: "request.resolved", requestId: "q1", resolution: "resolved" },
    ])
    for (const { body } of emitted) {
      expect(parseProviderEvent({ ...body, seq: 1 }).kind).toBe("event")
    }
  })

  it("rejects a second answer with already_resolved and leaves the first outcome", async () => {
    const { broker, emitted, open } = setup()
    const request = open("q1")
    broker.respond("q1", { decision: "decline" })
    const before = emitted.length
    expect(errorCode(() => broker.respond("q1", { decision: "accept" }))).toBe("already_resolved")
    expect(emitted.length).toBe(before)
    await expect(request.outcome).resolves.toEqual({
      kind: "resolved",
      response: { decision: "decline" },
    })
  })

  it("answers request_not_live for an unknown id, as after a backend restart", () => {
    const { broker, emitted } = setup()
    expect(errorCode(() => broker.respond("gone", {}))).toBe("request_not_live")
    expect(emitted).toEqual([])
    const restarted = new RequestBroker()
    expect(errorCode(() => restarted.respond("gone", {}))).toBe("request_not_live")
  })

  it("expires pending requests of a provider, publishes expired, and rejects answers with request_not_live", async () => {
    const { broker, emitted, open } = setup()
    const claude = open("q1", "t1", "claude")
    const codex = open("q2", "t2", "codex")
    broker.expire({ provider: "claude" })
    await expect(claude.outcome).resolves.toEqual({ kind: "expired" })
    expect(broker.state("q1")).toBe("expired")
    expect(broker.state("q2")).toBe("pending")
    expect(errorCode(() => broker.respond("q1", {}))).toBe("request_not_live")
    expect(resolutions(emitted)).toEqual([
      { type: "request.resolved", requestId: "q1", resolution: "expired" },
    ])
    expect(items(emitted).at(-1)).toMatchObject({ id: "q1", status: "cancelled", live: false })
    broker.respond("q2", { decision: "accept" })
    await expect(codex.outcome).resolves.toMatchObject({ kind: "resolved" })
  })

  it("answers request_not_live when the request belongs to another thread", () => {
    const { broker, open } = setup()
    open("q1", "t1")
    expect(errorCode(() => broker.respond("q1", {}, { threadId: "t2" }))).toBe("request_not_live")
    expect(broker.state("q1")).toBe("pending")
  })

  it("expires by thread", async () => {
    const { broker, open } = setup()
    const a = open("q1", "t1")
    open("q2", "t2")
    broker.expire({ threadId: "t1" })
    await expect(a.outcome).resolves.toEqual({ kind: "expired" })
    expect(broker.state("q2")).toBe("pending")
  })

  it("cancels pending requests of a thread when the turn is interrupted", async () => {
    const { broker, emitted, open } = setup()
    const request = open("q1")
    broker.cancelThread("t1")
    await expect(request.outcome).resolves.toEqual({ kind: "cancelled" })
    expect(broker.state("q1")).toBe("cancelled")
    expect(resolutions(emitted).at(-1)).toMatchObject({ resolution: "cancelled" })
    expect(errorCode(() => broker.respond("q1", {}))).toBe("request_not_live")
  })

  it("cancels when the abort signal fires, and an answer after expiry loses the race", async () => {
    const { broker, emitted } = setup()
    const controller = new AbortController()
    const request = broker.open({
      threadId: "t1",
      provider: "claude",
      item: approvalItem("q1"),
      emit: (body) => emitted.push({ threadId: "t1", body }),
      signal: controller.signal,
    })
    controller.abort()
    await expect(request.outcome).resolves.toEqual({ kind: "cancelled" })
    broker.expire({ threadId: "t1" })
    expect(resolutions(emitted)).toHaveLength(1)
  })

  it("settles an already aborted signal immediately as cancelled", async () => {
    const { broker } = setup()
    const controller = new AbortController()
    controller.abort()
    const request = broker.open({
      threadId: "t1",
      provider: "claude",
      item: approvalItem("q1"),
      emit: () => undefined,
      signal: controller.signal,
    })
    await expect(request.outcome).resolves.toEqual({ kind: "cancelled" })
  })

  it("lets the opener complete the published item with the response, for example the answers", () => {
    const { broker, emitted } = setup()
    broker.open({
      threadId: "t1",
      provider: "claude",
      item: approvalItem("q1"),
      emit: (body) => emitted.push({ threadId: "t1", body }),
      complete: (item, response) => ({ ...item, title: String(response) }),
    })
    broker.respond("q1", "done")
    expect(items(emitted).at(-1)).toMatchObject({ title: "done", status: "completed" })
  })

  it("rejects an invalid response without settling the request", () => {
    const { broker, emitted } = setup()
    broker.open({
      threadId: "t1",
      provider: "claude",
      item: approvalItem("q1"),
      emit: (body) => emitted.push({ threadId: "t1", body }),
      validate: (response) => response === "ok",
    })
    expect(errorCode(() => broker.respond("q1", "bad"))).toBe("invalid_response")
    expect(broker.state("q1")).toBe("pending")
    broker.respond("q1", "ok")
    expect(broker.state("q1")).toBe("resolved")
  })
})
