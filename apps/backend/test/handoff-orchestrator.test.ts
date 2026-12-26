import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HandoffItem, ModelSelection, TurnItem } from "@aivora/contracts"
import { afterEach, describe, expect, it } from "vitest"
import { readRecord } from "../src/database.ts"
import { createAcpAdapter } from "../src/providers/acp/acp-adapter.ts"
import type { ProviderAdapter } from "../src/providers/adapter.ts"
import { SESSION_NOT_FOUND } from "../src/providers/claude/claude-events.ts"
import type { ProviderInstanceDescriptor } from "../src/providers/instance-registry.ts"
import { RequestBroker } from "../src/providers/request-broker.ts"
import { SessionOrchestrator } from "../src/session/orchestrator.ts"
import { StateStore } from "../src/session/state-store.ts"
import { removeData } from "./lib/database.ts"
import { FakeAdapter, SELECTION, THREAD } from "./lib/fake-provider.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) removeData(dir)
})

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aivora-handoff-"))
  dirs.push(dir)
  return dir
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

const CODEX: ModelSelection = { provider: "codex", model: "gpt-6-luna", options: [] }
const CODEX_KEY = "codex:instance:codex"
const CLAUDE_KEY = "claude:instance:claude"

function descriptor(
  instanceId: string,
  driver: "claude" | "codex",
  overrides: Partial<ProviderInstanceDescriptor> = {},
): ProviderInstanceDescriptor {
  return {
    instanceId,
    driver,
    displayName: instanceId,
    enabled: true,
    isDefault: instanceId === driver,
    continuationKey: `${driver}:instance:${instanceId}`,
    ...overrides,
  }
}

function build(
  options: {
    claude?: FakeAdapter
    codex?: FakeAdapter
    acp?: ProviderAdapter
    dir?: string
    env?: Record<string, string | undefined>
    window?: number
  } = {},
) {
  const broker = new RequestBroker()
  const claude = options.claude ?? new FakeAdapter(broker)
  const codex = options.codex ?? new FakeAdapter(broker, { provider: "codex", inject: "none" })
  const acp = options.acp ?? new FakeAdapter(broker, { provider: "acp", inject: "none" })
  const descriptors = new Map<string, ProviderInstanceDescriptor>([
    ["claude", descriptor("claude", "claude")],
    ["codex", descriptor("codex", "codex")],
    ["acp", descriptor("acp", "acp" as "claude")],
    ["claude_a", descriptor("claude_a", "claude", { continuationKey: "claude:home:/same" })],
    ["claude_b", descriptor("claude_b", "claude", { continuationKey: "claude:home:/same" })],
    ["claude_c", descriptor("claude_c", "claude", { continuationKey: "claude:home:/other" })],
  ])
  const store = new StateStore({
    selection: SELECTION,
    ...(options.dir === undefined ? {} : { dir: options.dir }),
  })
  const orchestrator = new SessionOrchestrator({
    adapters: {
      claude,
      claude_a: claude,
      claude_b: claude,
      claude_c: claude,
      codex,
      acp,
    },
    instances: (instanceId) => descriptors.get(instanceId),
    broker,
    store,
    cwd: process.cwd(),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.window === undefined ? {} : { contextWindowTokens: () => options.window }),
  })
  return { broker, claude, codex, acp, descriptors, store, orchestrator }
}

function handoffs(orchestrator: SessionOrchestrator): HandoffItem[] {
  return orchestrator
    .snapshot()
    .items.filter((item): item is HandoffItem => item.type === "handoff")
}

function errors(orchestrator: SessionOrchestrator): TurnItem[] {
  return orchestrator.snapshot().items.filter((item) => item.type === "error")
}

async function runClaude(buildResult: ReturnType<typeof build>, text: string): Promise<string> {
  const accepted = await buildResult.orchestrator.prompt({ text })
  if (!accepted.ok) throw new Error(JSON.stringify(accepted))
  await settle()
  return accepted.runId
}

describe("the providers used in a chat", () => {
  it("lists each provider that ran once, in order, also after a restart", async () => {
    const dir = dataDir()
    const built = build({ dir })
    expect(built.orchestrator.summary()).toBeUndefined()
    await runClaude(built, "uno")
    built.claude.finish()
    await settle()
    expect(built.orchestrator.summary()).toMatchObject({
      providerId: "claude",
      usedProviderIds: ["claude"],
    })
    await built.orchestrator.prompt({ text: "dos", selection: CODEX })
    await settle()
    built.codex.finish()
    await settle()
    const both = { providerId: "codex", usedProviderIds: ["claude", "codex"] }
    expect(built.orchestrator.summary()).toMatchObject(both)
    await built.orchestrator.close()
    expect(build({ dir }).orchestrator.summary()).toMatchObject(both)
  })

  it("does not list a provider whose queued message was removed", async () => {
    const dir = dataDir()
    const built = build({ dir })
    await runClaude(built, "uno")
    const queued = await built.orchestrator.prompt({ text: "dos", selection: CODEX })
    if (!queued.ok) throw new Error(JSON.stringify(queued))
    const onlyClaude = { providerId: "claude", usedProviderIds: ["claude"] }
    expect(built.orchestrator.summary()).toMatchObject(onlyClaude)
    await built.orchestrator.cancel(queued.runId)
    built.claude.finish()
    await settle()
    await built.orchestrator.close()
    expect(build({ dir }).orchestrator.summary()).toMatchObject(onlyClaude)
  })
})

describe("provider handoff", () => {
  it("writes a full handoff before the user message when switching to Codex inline", async () => {
    const built = build()
    const first = await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    const accepted = await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    expect(accepted.ok).toBe(true)
    await settle()
    const items = built.orchestrator.snapshot().items
    const handoff = items.find((item) => item.type === "handoff")
    const user = items.find((item) => item.id.endsWith(":user") && item.runId !== first)
    expect(handoff).toMatchObject({
      type: "handoff",
      strategy: "full_thread_summary",
      fromProviderIds: ["claude"],
      toProviderId: "codex",
      toModel: CODEX,
      status: "completed",
    })
    expect(user?.ordinal).toBeGreaterThan(handoff?.ordinal ?? 0)
    expect((handoff as HandoffItem).summary).toContain("Provider context handoff. Thread: main.")
    expect((handoff as HandoffItem).summary).toContain("Covered app runs: 1-1.")
    expect((handoff as HandoffItem).summary).toContain("hola claude")
    expect(user).not.toHaveProperty("modelSwitch")
    expect(built.codex.calls.join("\n")).toContain("User message:\nsigue")
    expect(built.codex.calls.join("\n")).toContain("Provider context handoff")
    const delivery = built.store.state.thread.deliveries?.[CODEX_KEY]
    expect(delivery?.state).toBe("inline")
    expect(delivery?.deliveredItemIds).toContain(`${first}:user`)
    await built.orchestrator.close()
  })

  it("delivers only the delta when returning to the previous provider", async () => {
    const built = build()
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "en codex", selection: CODEX })
    await settle()
    built.codex.finish()
    await settle()
    await built.orchestrator.prompt({ text: "vuelve", selection: SELECTION })
    await settle()
    const items = handoffs(built.orchestrator)
    expect(items).toHaveLength(2)
    expect(items[1]).toMatchObject({
      strategy: "delta_since_target_last_seen",
      fromProviderIds: ["codex"],
      toProviderId: "claude",
    })
    expect(items[1]?.summary).toContain("Covered app runs: 2-2.")
    expect(items[1]?.summary).toContain("en codex")
    expect(items[1]?.summary).not.toContain("hola claude")
    expect(built.claude.calls.join("\n")).toContain("resume:native-1:")
    await built.orchestrator.close()
  })

  it("does not handoff between instances sharing the continuation key", async () => {
    const built = build()
    await built.orchestrator.prompt({
      text: "one",
      selection: {
        provider: "claude",
        instanceId: "claude_a",
        model: SELECTION.model,
        options: [],
      },
    })
    await settle()
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({
      text: "two",
      selection: {
        provider: "claude",
        instanceId: "claude_b",
        model: SELECTION.model,
        options: [],
      },
    })
    await settle()
    expect(handoffs(built.orchestrator)).toEqual([])
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({
      text: "three",
      selection: {
        provider: "claude",
        instanceId: "claude_c",
        model: SELECTION.model,
        options: [],
      },
    })
    await settle()
    expect(handoffs(built.orchestrator)).toHaveLength(1)
    expect(handoffs(built.orchestrator)[0]).toMatchObject({
      strategy: "full_thread_summary",
      toProviderId: "claude",
    })
    await built.orchestrator.close()
  })

  it("injects history into Codex natively before the turn", async () => {
    const broker = new RequestBroker()
    const codex = new FakeAdapter(broker, { provider: "codex", inject: "ok" })
    const built = build({ codex })
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    await settle()
    expect(codex.injections).toHaveLength(1)
    expect(codex.injections[0]?.coverage).toContain("Provider context handoff")
    expect(codex.injections[0]?.messages.length).toBeGreaterThan(0)
    expect(codex.injections[0]?.messages[0]?.text).toContain("[Historical user;")
    const injectAt = codex.calls.findIndex((call) => call.startsWith("inject:"))
    const turnAt = codex.calls.findIndex((call) => call.startsWith("turn:sigue"))
    expect(injectAt).toBeGreaterThanOrEqual(0)
    expect(turnAt).toBeGreaterThan(injectAt)
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.state).toBe("injected")
    await built.orchestrator.close()
  })

  it("falls back to inline delivery when inject_items is missing (-32601)", async () => {
    const broker = new RequestBroker()
    const codex = new FakeAdapter(broker, { provider: "codex", inject: "methodNotFound" })
    const built = build({ codex })
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    await settle()
    expect(codex.calls.join("\n")).toContain("User message:\nsigue")
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.state).toBe("inline")
    await built.orchestrator.close()
  })

  it("keeps a slash command without inline context and delivers it on the next prompt", async () => {
    const built = build()
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "/compacta", selection: CODEX })
    await settle()
    expect(built.codex.calls.join("\n")).not.toContain("Provider context handoff")
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.deferredContext).toContain(
      "Provider context handoff",
    )
    built.codex.finish()
    await settle()
    await built.orchestrator.prompt({ text: "continua", selection: CODEX })
    await settle()
    expect(built.codex.calls.join("\n")).toContain("User message:\ncontinua")
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.deferredContext).toBeUndefined()
    await built.orchestrator.close()
  })

  it("fails with the uncertain message and recovers with a fresh full summary", async () => {
    const broker = new RequestBroker()
    const codex = new FakeAdapter(broker, { provider: "codex", inject: "error" })
    const built = build({ codex })
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    await settle()
    expect(errors(built.orchestrator)[0]).toMatchObject({
      type: "error",
      failure: {
        class: "provider_error",
        retryable: true,
        message:
          "No se pudo confirmar si el historial de la conversación llegó al proveedor. Reintenta el turno para recuperar la sesión.",
      },
    })
    expect(handoffs(built.orchestrator)[0]?.status).toBe("failed")
    await built.orchestrator.prompt({ text: "otra vez", selection: CODEX })
    await settle()
    codex.injectMode = "ok"
    await built.orchestrator.prompt({ text: "de nuevo", selection: CODEX })
    await settle()
    const recovered = handoffs(built.orchestrator).at(-1)
    expect(recovered).toMatchObject({ strategy: "full_thread_summary", status: "completed" })
    expect(codex.calls.filter((call) => call.startsWith("start:"))).toHaveLength(2)
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.state).toBe("injected")
    await built.orchestrator.close()
  })

  it("fails the run instead of truncating the message when the budget cannot fit the header", async () => {
    const built = build({ window: 20_000 })
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    const huge = "x".repeat(40_000)
    await built.orchestrator.prompt({ text: huge, selection: CODEX })
    await settle()
    expect(errors(built.orchestrator).at(-1)).toMatchObject({
      failure: {
        message:
          "La petición deja muy poco contexto para un traspaso entre proveedores. Acórtala o usa un modelo con más contexto; la petición actual no se ha truncado.",
      },
    })
    const user = built.orchestrator
      .snapshot()
      .items.filter((item) => item.type === "user_message")
      .at(-1)
    expect(user?.type === "user_message" ? user.text.length : 0).toBe(40_000)
    expect(handoffs(built.orchestrator)[0]?.status).toBe("failed")
    await built.orchestrator.close()
  })

  it("rejects the send before starting when the previous provider has background work", async () => {
    const built = build()
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    built.claude.backgroundWork = true
    const refused = await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    expect(refused).toEqual({
      ok: false,
      code: "validation_error",
      message:
        "El proveedor anterior sigue ejecutando agentes o comandos en segundo plano y cambiar los terminaría. Espera a que terminen o pulsa Detener, y vuelve a enviar el mensaje.",
    })
    expect(handoffs(built.orchestrator)).toEqual([])
    await built.orchestrator.close()
  })

  it("restores native threads and deliveries from disk without redelivering", async () => {
    const dir = dataDir()
    const first = build({ dir })
    await runClaude(first, "hola claude")
    first.claude.finish()
    await settle()
    await first.orchestrator.prompt({ text: "en codex", selection: CODEX })
    await settle()
    first.codex.finish()
    await settle()
    await first.orchestrator.close()

    const persisted = readRecord(dir, "session-state.json") as unknown as {
      thread: { nativeThreads?: Record<string, unknown>; deliveries?: Record<string, unknown> }
    }
    expect(persisted.thread.nativeThreads?.[CODEX_KEY]).toBeDefined()
    expect(persisted.thread.deliveries?.[CODEX_KEY]).toBeDefined()

    const reopened = build({ dir })
    const before = handoffs(reopened.orchestrator)
    expect(before).toHaveLength(1)
    await reopened.orchestrator.prompt({ text: "sigue en codex", selection: CODEX })
    await settle()
    expect(handoffs(reopened.orchestrator)).toEqual(before)
    expect(reopened.codex.calls.join("\n")).toContain("resume:native-codex-1:sigue en codex")
    await reopened.orchestrator.close()
  })

  it("continues in a new session with the history when Claude lost the old one", async () => {
    const built = build()
    await runClaude(built, "recuerda papaya")
    built.claude.finish()
    await settle()
    const lost = await runClaude(built, "sigue")
    built.claude.hub.emit(THREAD, {
      type: "run.updated",
      run: {
        id: built.claude.adapterRunId,
        status: "failed",
        updatedAt: new Date().toISOString(),
        failure: { class: "provider_error", code: SESSION_NOT_FOUND, message: "perdida" },
      },
    })
    await settle()
    expect(built.orchestrator.snapshot().runs.find((run) => run.id === lost)?.status).toBe("failed")
    await runClaude(built, "otra vez")
    const call = built.claude.calls.at(-1)
    expect(call).toMatch(/^start:/)
    expect(call).toContain("recuerda papaya")
    expect(call).toContain("otra vez")
    await built.orchestrator.close()
  })

  it("reads a legacy state file without the new fields", async () => {
    const dir = dataDir()
    writeFileSync(
      join(dir, "session-state.json"),
      JSON.stringify({
        thread: {
          provider: "claude",
          instanceId: "claude",
          selection: SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          cursor: 0,
          queue: [],
          queueHeld: false,
          pendingRequests: [],
        },
        preferences: { idleCompaction: "ask" },
      }),
    )
    const store = new StateStore({ selection: SELECTION, dir })
    expect(store.state.thread.nativeThreads).toEqual({})
    expect(store.state.thread.deliveries).toEqual({})
    expect(store.state.thread.runHistory).toEqual([])
    const built = build({ dir })
    const accepted = await built.orchestrator.prompt({ text: "hola" })
    expect(accepted.ok).toBe(true)
    await settle()
    expect(built.claude.calls.join("\n")).toContain("start:hola")
    await built.orchestrator.close()
  })

  it("delivers inline to an ACP destination whose adapter declares the capability", async () => {
    const broker = new RequestBroker()
    const delegate = new FakeAdapter(broker, { provider: "acp", inject: "none" })
    const acp = createAcpAdapter(delegate)
    expect(acp.provider).toBe("acp")
    expect(acp.supportsProviderSwitching).toBe(true)
    expect(acp.injectHistory).toBeUndefined()
    const built = build({ acp })
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({
      text: "sigue",
      selection: { provider: "acp", model: "acp-model", options: [] },
    })
    await settle()
    expect(handoffs(built.orchestrator)).toHaveLength(1)
    expect(handoffs(built.orchestrator)[0]).toMatchObject({
      strategy: "full_thread_summary",
      toProviderId: "acp",
      status: "completed",
    })
    expect(delegate.calls.join("\n")).toContain("User message:\nsigue")
    expect(built.store.state.thread.deliveries?.["acp:instance:acp"]?.state).toBe("inline")
    await built.orchestrator.close()
  })

  it("rolls the delivery back to not-sent when native startup is rejected and redelivers on resend", async () => {
    const broker = new RequestBroker()
    const codex = new FakeAdapter(broker, { provider: "codex", inject: "ok" })
    codex.failStart = true
    const built = build({ codex })
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    await settle()
    expect(errors(built.orchestrator)).toHaveLength(1)
    expect(errors(built.orchestrator)[0]).toMatchObject({
      failure: { class: "provider_error", message: "boom start" },
    })
    const rolledBack = built.store.state.thread.deliveries?.[CODEX_KEY]
    expect(rolledBack?.state).toBeUndefined()
    expect(rolledBack?.pendingItemIds).toBeUndefined()
    expect(handoffs(built.orchestrator)[0]?.status).toBe("failed")
    codex.failStart = false
    await built.orchestrator.prompt({ text: "otra vez", selection: CODEX })
    await settle()
    expect(errors(built.orchestrator)).toHaveLength(1)
    expect(handoffs(built.orchestrator)).toHaveLength(2)
    expect(handoffs(built.orchestrator)[1]).toMatchObject({
      strategy: "full_thread_summary",
      status: "completed",
    })
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.state).toBe("injected")
    await built.orchestrator.close()
  })

  it("rejects a queued provider switch at run start when the previous provider still has background work", async () => {
    const built = build()
    await runClaude(built, "hola claude")
    const queued = await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    expect(queued.ok && queued.status === "queued").toBe(true)
    built.claude.backgroundWork = true
    built.claude.finish()
    await settle()
    expect(errors(built.orchestrator).at(-1)).toMatchObject({
      failure: {
        class: "provider_error",
        retryable: true,
        message:
          "El proveedor anterior sigue ejecutando agentes o comandos en segundo plano y cambiar los terminaría. Espera a que terminen o pulsa Detener, y vuelve a enviar el mensaje.",
      },
    })
    expect(handoffs(built.orchestrator)[0]?.status).toBe("failed")
    expect(built.codex.calls).toEqual([])
    expect(built.claude.calls).not.toContain("close")
    await built.orchestrator.close()
  })

  it.each(["interrupt", "forceStop"] as const)(
    "%s ends the background work of an idle session, and the switch goes through",
    async (stop) => {
      const built = build()
      const runId = await runClaude(built, "hola claude")
      built.claude.finish()
      await settle()
      built.claude.backgroundWork = true
      expect(await built.orchestrator[stop]()).toEqual({ ok: true, runId })
      expect(built.claude.calls.at(-1)).toBe("close")
      built.claude.backgroundWork = false
      expect(await built.orchestrator[stop]()).toMatchObject({ code: "nothing_to_stop" })
      expect(await built.orchestrator.prompt({ text: "sigue", selection: CODEX })).toMatchObject({
        ok: true,
      })
      await settle()
      expect(built.codex.calls).toHaveLength(1)
      await built.orchestrator.close()
    },
  )

  it("persists only historical types and excludes queued runs cancelled before starting", async () => {
    const broker = new RequestBroker()
    const richClaude = new FakeAdapter(broker, { rich: true })
    const built = build({ claude: richClaude })
    const first = await runClaude(built, "hola claude")
    const queued = await built.orchestrator.prompt({ text: "cancelled queued text" })
    if (!queued.ok) throw new Error(JSON.stringify(queued))
    expect(await built.orchestrator.cancel(queued.runId)).toEqual({ ok: true })
    richClaude.finish()
    await settle()
    const persistedKinds =
      built.store.state.thread.runHistory
        ?.find((entry) => entry.runId === first)
        ?.messages.map((message) => message.kind) ?? []
    expect(persistedKinds).toContain("command_execution")
    expect(persistedKinds).toContain("file_change")
    expect(persistedKinds).not.toContain("reasoning")
    expect(persistedKinds).not.toContain("dynamic_tool")
    await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    await settle()
    const summary = handoffs(built.orchestrator)[0]?.summary ?? ""
    expect(summary).toContain("Command: ls")
    expect(summary).toContain("File change: src/b.ts")
    expect(summary).not.toContain("SECRET REASONING")
    expect(summary).not.toContain("mcp.secret")
    expect(summary).not.toContain("cancelled queued text")
    expect(summary).toContain("Covered app runs: 1-1.")
    await built.orchestrator.close()
  })

  it("keeps the handoff item when the run carrying it is interrupted", async () => {
    const built = build()
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    const accepted = await built.orchestrator.prompt({ text: "sigue", selection: CODEX })
    if (!accepted.ok) throw new Error(JSON.stringify(accepted))
    await settle()
    expect(await built.orchestrator.interrupt()).toEqual({ ok: true, runId: accepted.runId })
    await settle()
    expect(handoffs(built.orchestrator)).toHaveLength(1)
    expect(handoffs(built.orchestrator)[0]?.status).toBe("completed")
    const run = built.orchestrator.snapshot().runs.find((c) => c.id === accepted.runId)
    expect(run?.status).toBe("interrupted")
    await built.orchestrator.close()
  })

  it("delivers inline context immediately for a path-like slash text", async () => {
    const built = build()
    await runClaude(built, "hola claude")
    built.claude.finish()
    await settle()
    await built.orchestrator.prompt({ text: "/ruta/otra", selection: CODEX })
    await settle()
    expect(built.codex.calls.join("\n")).toContain("User message:\n/ruta/otra")
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.deferredContext).toBeUndefined()
    expect(built.store.state.thread.deliveries?.[CODEX_KEY]?.state).toBe("inline")
    await built.orchestrator.close()
  })

  it("keeps the legacy active thread untouched when nothing is delivered yet", async () => {
    const built = build()
    await runClaude(built, "hola")
    built.claude.finish()
    await settle()
    expect(built.store.state.thread.nativeThreads?.[CLAUDE_KEY]?.resumeId).toBe("native-1")
    expect(built.store.state.thread.runHistory?.[0]?.messages.length).toBeGreaterThan(0)
    await built.orchestrator.close()
  })
})
