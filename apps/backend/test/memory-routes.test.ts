import type { MemoryStatus } from "@aivora/contracts"
import { describe, expect, it, vi } from "vitest"

import { createAuditLog } from "../src/audit-log.ts"
import { BACKEND_TOKEN_ENV } from "../src/env.ts"
import { LessonApprovals } from "../src/memory/lesson-approvals.ts"
import type { MemoryService } from "../src/memory/memory-service.ts"
import { cliEnvironment } from "../src/providers/probe-cli.ts"
import { startServer } from "../src/server.ts"

const STATUS: MemoryStatus = {
  state: "ready",
  checking: false,
  downloadBytes: 1,
  version: "1.0.0",
  latest: "1.1.0",
  engram: { version: "1.0.5", usable: true },
}

describe("the memory route", () => {
  it("needs the bearer, refuses unknown actions and records the consent", async () => {
    const audit = createAuditLog()
    const service = {
      version: "1.0.0",
      status: () => STATUS,
      connection: () => ({ endpoint: "http://127.0.0.1:1", token: "private" }),
      installed: () => true,
      ready: async () => undefined,
      use: () => Promise.reject(new Error("closed")),
      removeProject: vi.fn(async () => undefined),
      purge: vi.fn(async () => undefined),
      exportSoon: vi.fn(),
      setObsidianFolder: vi.fn(async (folder: string | undefined) =>
        folder === "C:/no" ? "La carpeta no existe." : undefined,
      ),
      start: vi.fn(),
      install: vi.fn(() => true),
      decline: vi.fn(async () => undefined),
      look: vi.fn(),
      check: vi.fn(),
      repair: vi.fn(() => true),
      update: vi.fn(() => true),
      close: async () => undefined,
    } satisfies MemoryService
    const server = await startServer({
      token: "launch",
      allowedOrigins: ["http://localhost:5173"],
      memory: { service, audit, approvals: new LessonApprovals({}) },
    })
    const url = `http://127.0.0.1:${server.port}/memory`
    const origin = { origin: "http://localhost:5173" }
    const headers = { ...origin, authorization: "Bearer launch" }
    const post = (action: string) =>
      fetch(url, { method: "POST", headers, body: JSON.stringify({ action }) })
    try {
      expect((await fetch(url, { headers: origin })).status).toBe(401)
      const body = await (await fetch(url, { headers })).text()
      expect(JSON.parse(body)).toEqual(STATUS)
      expect(body).not.toContain("private")
      expect((await post("close")).status).toBe(400)
      for (const action of ["install", "decline", "look", "check", "repair", "update"] as const) {
        expect((await post(action)).status).toBe(200)
        expect(service[action]).toHaveBeenCalledOnce()
      }
      const send = (path: string, method: string, sent: unknown) =>
        fetch(`${url}/${path}`, { method, headers, body: JSON.stringify(sent) })
      expect((await send("entries", "POST", { clientId: "../otro" })).status).toBe(400)
      expect(await (await send("entries", "POST", {})).json()).toEqual({
        ok: false,
        message: "La memoria no está disponible ahora.",
      })
      const approval = JSON.stringify({ clientId: "sol", approve: { id: 1, revision: 1 } })
      for (const [reachable, status] of [
        [{}, 401],
        [origin, 401],
        [{ ...origin, authorization: "Bearer private" }, 401],
        [{ authorization: "Bearer launch" }, 403],
      ] as const) {
        const refused = await fetch(`${url}/entries`, {
          method: "POST",
          headers: reachable,
          body: approval,
        })
        expect(refused.status).toBe(status)
      }
      expect(cliEnvironment({ [BACKEND_TOKEN_ENV]: "launch" })).toEqual({})
      expect((await send("obsidian", "PUT", { folder: 3 })).status).toBe(400)
      expect((await send("obsidian", "PUT", { folder: "C:/no" })).status).toBe(400)
      expect((await send("obsidian", "PUT", { folder: null })).status).toBe(200)
      expect(service.setObsidianFolder.mock.calls).toEqual([["C:/no"], [undefined]])
      expect(audit.records()).toMatchObject([
        { event: "capability.consent", id: "memory", version: "1.0.5", actor: "user" },
        { event: "capability.consent", id: "memory", version: "1.1.0", actor: "user" },
      ])
    } finally {
      await server.close()
    }
  })
})
