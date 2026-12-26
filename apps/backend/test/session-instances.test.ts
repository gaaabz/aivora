import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ModelSelection } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { readRecord } from "../src/database.ts"
import type {
  ProviderAdapter,
  ThreadHandle,
  ThreadResume,
  ThreadStart,
  TurnInput,
} from "../src/providers/adapter.ts"
import { ProviderEventHub } from "../src/providers/adapter.ts"
import type { ProviderInstanceDescriptor } from "../src/providers/instance-registry.ts"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { StateStore } from "../src/session/state-store.ts"
import { removeData } from "./lib/database.ts"
import { FakeAdapter, SELECTION } from "./lib/fake-provider.ts"

const dirs: string[] = []

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aivora-session-instances-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeData(dir)
})

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

function descriptor(
  instanceId: string,
  driver: "claude" | "codex",
  overrides: Partial<ProviderInstanceDescriptor> = {},
): ProviderInstanceDescriptor {
  return {
    instanceId,
    driver,
    displayName: instanceId === driver ? "Claude Code" : "Claude personal",
    enabled: true,
    isDefault: instanceId === driver,
    continuationKey: `${driver}:instance:${instanceId}`,
    ...overrides,
  }
}

function build(
  descriptors: Map<string, ProviderInstanceDescriptor>,
  adapterMap: Record<string, ProviderAdapter>,
  dir?: string,
) {
  const broker = new RequestBroker()
  const store = new StateStore({ selection: SELECTION, ...(dir === undefined ? {} : { dir }) })
  const orchestrator = new SessionOrchestrator({
    adapters: adapterMap,
    instances: (instanceId) => descriptors.get(instanceId),
    broker,
    store,
    cwd: dir ?? process.cwd(),
  })
  return { broker, store, orchestrator }
}

class InstanceFakeAdapter implements ProviderAdapter {
  readonly provider = "claude" as const
  readonly supportsProviderSwitching = true
  readonly hub = new ProviderEventHub()
  readonly calls: string[] = []
  #runs = 0
  #prefix: string

  constructor(prefix: string) {
    this.#prefix = prefix
  }

  #begin(): string {
    this.#runs += 1
    const runId = `${this.#prefix}-run-${this.#runs}`
    this.hub.emit("main", {
      type: "run.updated",
      run: { id: runId, status: "running", updatedAt: new Date().toISOString() },
    })
    return runId
  }

  async start(input: ThreadStart): Promise<ThreadHandle> {
    this.calls.push(`start:${input.text}`)
    this.#begin()
    return { resumeId: "native-1" }
  }

  async resume(input: ThreadResume): Promise<ThreadHandle> {
    this.calls.push(`resume:${input.resumeId}:${input.text}`)
    this.#begin()
    return { resumeId: input.resumeId }
  }

  async sendTurn(input: TurnInput): Promise<void> {
    this.calls.push(`turn:${input.text}`)
    this.#begin()
  }

  interrupt(): Promise<void> {
    return Promise.resolve()
  }

  respond(): Promise<void> {
    return Promise.resolve()
  }

  async close(): Promise<void> {
    this.hub.end("main")
  }

  events(threadId: string) {
    return this.hub.subscribe(threadId)
  }

  finish(): void {
    this.hub.emit("main", {
      type: "run.updated",
      run: {
        id: `${this.#prefix}-run-${this.#runs}`,
        status: "completed",
        updatedAt: new Date().toISOString(),
      },
    })
  }
}

const personal: ModelSelection = {
  provider: "claude",
  instanceId: "claude_personal",
  model: "claude-opus-5-5",
  options: [],
}

describe("sessions by provider instance", () => {
  it("resolves the default instance when the selection has no instanceId", async () => {
    const broker = new RequestBroker()
    const adapter = new FakeAdapter(broker)
    const descriptors = new Map([["claude", descriptor("claude", "claude")]])
    const store = new StateStore({ selection: SELECTION })
    const orchestrator = new SessionOrchestrator({
      adapters: { claude: adapter },
      instances: (instanceId) => descriptors.get(instanceId),
      broker,
      store,
      cwd: process.cwd(),
    })
    const accepted = await orchestrator.prompt({ text: "hola" })
    expect(accepted.ok).toBe(true)
    await settle()
    expect(adapter.calls).toContain("start:hola")
    await orchestrator.close()
  })

  it("opens the session on the selected instance adapter and persists instanceId on the thread", async () => {
    const dir = dataDir()
    const broker = new RequestBroker()
    const personalAdapter = new FakeAdapter(broker)
    const descriptors = new Map([
      ["claude", descriptor("claude", "claude")],
      ["claude_personal", descriptor("claude_personal", "claude")],
    ])
    const { store, orchestrator } = build(descriptors, { claude_personal: personalAdapter }, dir)
    const accepted = await orchestrator.prompt({ text: "hola personal", selection: personal })
    expect(accepted.ok).toBe(true)
    await settle()
    expect(personalAdapter.calls).toContain("start:hola personal")
    expect(store.state.thread.instanceId).toBe("claude_personal")
    expect(store.state.thread.provider).toBe("claude")
    const persisted = readRecord(dir, "session-state.json") as unknown as {
      thread: { instanceId?: string; provider?: string }
    }
    expect(persisted.thread.instanceId).toBe("claude_personal")
    await orchestrator.close()
  })

  it("rejects an instance of another driver, an unknown instance and a disabled instance with exact messages", async () => {
    const broker = new RequestBroker()
    const adapter = new FakeAdapter(broker)
    const descriptors = new Map([
      ["claude", descriptor("claude", "claude")],
      [
        "claude_personal",
        descriptor("claude_personal", "claude", { displayName: "Claude personal" }),
      ],
      [
        "claude_off",
        descriptor("claude_off", "claude", {
          displayName: "Claude apagado",
          enabled: false,
        }),
      ],
      ["codex_home", descriptor("codex_home", "codex", { displayName: "Codex casa" })],
    ])
    const { orchestrator } = build(descriptors, { claude: adapter })
    await expect(
      orchestrator.prompt({
        text: "x",
        selection: { ...personal, instanceId: "codex_home" },
      }),
    ).resolves.toEqual({
      ok: false,
      code: "validation_error",
      message: expect.stringContaining("no corresponde"),
    })
    await expect(
      orchestrator.prompt({
        text: "x",
        selection: { ...personal, instanceId: "claude_missing" },
      }),
    ).resolves.toEqual({
      ok: false,
      code: "validation_error",
      message: "La instancia de proveedor 'claude_missing' no existe.",
    })
    await expect(
      orchestrator.prompt({
        text: "x",
        selection: { ...personal, instanceId: "claude_off" },
      }),
    ).resolves.toEqual({
      ok: false,
      code: "validation_error",
      message: "Claude apagado está desactivado en los ajustes de Aivora.",
    })
    await orchestrator.close()
  })

  it("keeps resumeId only when the new instance shares the continuation key", async () => {
    const adapterA = new InstanceFakeAdapter("a")
    const adapterB = new InstanceFakeAdapter("b")
    const adapterC = new InstanceFakeAdapter("c")
    const descriptors = new Map([
      ["claude_a", descriptor("claude_a", "claude", { continuationKey: "claude:home:/same" })],
      ["claude_b", descriptor("claude_b", "claude", { continuationKey: "claude:home:/same" })],
      ["claude_c", descriptor("claude_c", "claude", { continuationKey: "claude:home:/other" })],
    ])
    const { orchestrator } = build(descriptors, {
      claude_a: adapterA,
      claude_b: adapterB,
      claude_c: adapterC,
    })
    const sel = (instanceId: string): ModelSelection => ({
      provider: "claude",
      instanceId,
      model: "claude-opus-5-5",
      options: [],
    })
    await orchestrator.prompt({ text: "one", selection: sel("claude_a") })
    await settle()
    adapterA.finish()
    await settle()
    await orchestrator.prompt({ text: "two", selection: sel("claude_b") })
    await settle()
    expect(adapterB.calls).toContain("resume:native-1:two")
    adapterB.finish()
    await settle()
    await orchestrator.prompt({ text: "three", selection: sel("claude_c") })
    await settle()
    expect(adapterC.calls.some((call) => call.startsWith("start:"))).toBe(true)
    expect(adapterC.calls.join("\n")).toContain("Provider context handoff")
    expect(adapterC.calls.join("\n")).toContain("three")
    expect(adapterC.calls.some((call) => call.startsWith("resume:"))).toBe(false)
    await orchestrator.close()
  })

  it("does not delete the thread when its instance is removed", async () => {
    const dir = dataDir()
    const broker = new RequestBroker()
    const adapter = new FakeAdapter(broker)
    const descriptors = new Map([
      ["claude", descriptor("claude", "claude")],
      ["claude_personal", descriptor("claude_personal", "claude")],
    ])
    const { store, orchestrator } = build(descriptors, { claude_personal: adapter }, dir)
    await orchestrator.prompt({ text: "hola", selection: personal })
    await settle()
    adapter.finish()
    await settle()
    await orchestrator.close()
    descriptors.delete("claude_personal")
    const reopened = build(descriptors, { claude_personal: adapter }, dir)
    expect(reopened.store.state.thread.selection.instanceId).toBe("claude_personal")
    expect(reopened.store.state.thread.instanceId).toBe("claude_personal")
    await expect(reopened.orchestrator.prompt({ text: "otra vez" })).resolves.toEqual({
      ok: false,
      code: "validation_error",
      message: "La instancia de proveedor 'claude_personal' no existe.",
    })
    expect(store.state.thread.selection.instanceId).toBe("claude_personal")
    await reopened.orchestrator.close()
  })
})
