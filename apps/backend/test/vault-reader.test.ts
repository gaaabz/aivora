import type { VaultResolution } from "@aivora/contracts"
import { describe, expect, it } from "vitest"
import { createAuditLog } from "../src/audit-log.ts"
import type { BrowserChannelPort } from "../src/browser-channel.ts"
import { createVaultReader } from "../src/vault/vault-reader.ts"

const QUERY = { capabilityId: "images", purpose: "media.google", clientId: "a" } as const

function setup(answer: (id: string) => unknown) {
  const audit = createAuditLog()
  const sent: unknown[] = []
  const listeners = new Set<(message: unknown) => void>()
  const port: BrowserChannelPort = {
    connected: true,
    send: (message) => {
      sent.push(message)
      const { id } = message as { id: string }
      queueMicrotask(() => {
        for (const listener of [...listeners]) listener(answer(id))
      })
    },
    onMessage: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return { audit, sent, listeners, read: createVaultReader({ port, audit, timeoutMs: 20 }) }
}

describe("the backend's vault reader", () => {
  it("asks for one purpose, hands the value over and audits without it", async () => {
    const { audit, sent, listeners, read } = setup((id) => ({
      type: "vault.answer",
      id,
      ok: true,
      value: "invented-value",
    }))
    await expect(read(QUERY)).resolves.toEqual({ ok: true, value: "invented-value" })
    expect(sent).toEqual([
      { type: "vault.request", id: expect.any(String), purpose: "media.google", clientId: "a" },
    ])
    expect(audit.records()).toMatchObject([
      {
        event: "secret.resolve",
        capabilityId: "images",
        handle: "media.google",
        outcome: "granted",
      },
    ])
    expect(JSON.stringify(audit.records())).not.toContain("invented-value")
    expect(listeners.size).toBe(0)
  })

  it("passes a refusal on and gives up when nobody answers it", async () => {
    const refused = setup((id) => ({ type: "vault.answer", id, ok: false, reason: "missing" }))
    await expect(refused.read(QUERY)).resolves.toEqual({ ok: false, reason: "missing" })
    const silent = setup(() => ({ type: "vault.answer", id: "other", ok: true, value: "x" }))
    const unavailable: VaultResolution = { ok: false, reason: "unavailable" }
    await expect(silent.read(QUERY)).resolves.toEqual(unavailable)
    expect(silent.listeners.size).toBe(0)
  })
})
