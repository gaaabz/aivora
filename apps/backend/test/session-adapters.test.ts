import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ErrorItem, ModelSelection } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { createProviderSettingsStore } from "../src/providers/settings-store.ts"
import { createSessionAdapters } from "../src/session/adapters.ts"
import { createAdapterForInstance } from "../src/session/instance-adapters.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { StateStore } from "../src/session/state-store.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const CODEX: ModelSelection = { provider: "codex", model: "gpt-5", options: [] }

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

function missingCodexEnv(): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "aivora-no-codex-"))
  dirs.push(dir)
  return { PATH: dir, AIVORA_CODEX_PATH: join(dir, "no-such-codex") }
}

describe("createSessionAdapters", () => {
  it("registers Claude and Codex on the same broker without starting either", () => {
    const store = new StateStore({ selection: SELECTION })
    const adapters = createSessionAdapters({
      broker: new RequestBroker(),
      store,
      codexEnv: missingCodexEnv(),
    })

    expect(Object.keys(adapters).sort()).toEqual(["claude", "codex"])
    expect(adapters.claude?.provider).toBe("claude")
    expect(adapters.codex?.provider).toBe("codex")
  })

  it("registers the ACP adapter with the switching capability declared and inline delivery", async () => {
    const broker = new RequestBroker()
    const store = new StateStore({ selection: SELECTION })
    const delegate = new FakeAdapter(broker, { provider: "acp", inject: "none" })
    expect(delegate.supportsProviderSwitching).toBeUndefined()
    const adapters = createSessionAdapters({
      broker,
      store,
      acpDelegate: delegate,
    })
    expect(Object.keys(adapters).sort()).toEqual(["acp", "claude", "codex"])
    expect(adapters.acp?.provider).toBe("acp")
    expect(adapters.acp?.supportsProviderSwitching).toBe(true)
    expect(adapters.acp?.injectHistory).toBeUndefined()
    await adapters.acp?.start({
      threadId: "main",
      cwd: process.cwd(),
      selection: { provider: "acp", model: "acp-model", options: [] },
      text: "hola",
    })
    expect(delegate.calls).toContain("start:hola")
    expect(() =>
      createAdapterForInstance("acp", "acp", {
        broker: new RequestBroker(),
        store,
        settings: createProviderSettingsStore(),
      }),
    ).toThrow("ACP provider adapter is not available")
  })

  it("accepts a Codex prompt without the binary and ends the run failed with an error item", async () => {
    const broker = new RequestBroker()
    const store = new StateStore({ selection: SELECTION })
    const orchestrator = new SessionOrchestrator({
      adapters: createSessionAdapters({ broker, store, codexEnv: missingCodexEnv() }),
      broker,
      store,
      cwd: process.cwd(),
    })

    const answer = await orchestrator.prompt({ text: "hola", selection: CODEX })
    await settle()

    expect(answer.ok).toBe(true)
    const snapshot = orchestrator.snapshot()
    expect(snapshot.runs.map((run) => run.status)).toEqual(["failed"])
    const error = snapshot.items.find((item): item is ErrorItem => item.type === "error")
    expect(error?.failure.message).toContain("Codex CLI")
    await orchestrator.close()
  })
})
