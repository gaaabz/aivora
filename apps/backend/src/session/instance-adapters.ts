import { MAIN_THREAD_ID } from "@aivora/contracts"
import type { AgentTools } from "../agent-tools/agent-tools.ts"
import { createAcpAdapter } from "../providers/acp/acp-adapter.ts"
import type { ProviderAdapter } from "../providers/adapter.ts"
import { manifestContextWindowTokens } from "../providers/catalog.ts"
import { createClaudeAdapter } from "../providers/claude/claude-adapter.ts"
import { createCodexAdapter } from "../providers/codex/codex-adapter.ts"
import { defaultInstanceDescriptors } from "../providers/instance-registry.ts"
import type { ModelManifestSource } from "../providers/model-manifest.ts"
import type { RequestBroker } from "../providers/request-broker.ts"
import type { ProviderSettingsSource } from "../providers/settings-store.ts"
import type { StateStore } from "./state-store.ts"

export interface SessionAdapterResolver {
  resolve(instanceId: string): ProviderAdapter | undefined
  beginTurn(instanceId: string): void
  endTurn(instanceId: string): void
  retire(instanceId: string): void
}

export interface InstanceAdaptersOptions {
  readonly broker: RequestBroker
  readonly store: StateStore
  readonly settings: ProviderSettingsSource
  readonly codexEnv?: Record<string, string | undefined>
  readonly modelManifest?: ModelManifestSource
  readonly acpDelegate?: ProviderAdapter
  readonly threadIds?: () => readonly string[]
  readonly tools?: AgentTools
}

export function createAdapterForInstance(
  driver: "claude" | "codex" | "acp",
  instanceId: string,
  options: InstanceAdaptersOptions,
): ProviderAdapter {
  if (driver === "acp") {
    if (options.acpDelegate === undefined) {
      throw new Error("ACP provider adapter is not available")
    }
    return createAcpAdapter(options.acpDelegate)
  }
  const manifest = options.modelManifest
  const contextWindowTokens = (slug: string) =>
    manifest === undefined
      ? undefined
      : manifestContextWindowTokens(manifest.current(), driver, slug)
  const tools = options.tools === undefined ? {} : { tools: options.tools }
  if (driver === "claude") {
    return createClaudeAdapter({
      ...tools,
      broker: options.broker,
      settings: options.settings,
      instanceId,
      contextWindowTokens,
      idleCompaction: () => options.store.state.preferences.idleCompaction,
      disableIdleCompaction: () => {
        options.store.state.preferences.idleCompaction = "off"
        options.store.save()
      },
    })
  }
  return createCodexAdapter({
    ...tools,
    broker: options.broker,
    settings: options.settings,
    instanceId,
    contextWindowTokens,
    ...(options.codexEnv === undefined ? {} : { env: options.codexEnv }),
  })
}

export function createSessionAdapterManager(
  options: InstanceAdaptersOptions,
): SessionAdapterResolver {
  const cache = new Map<string, ProviderAdapter>()
  const activeTurns = new Map<string, number>()
  const pendingRetire = new Set<string>()

  function drop(instanceId: string): void {
    const adapter = cache.get(instanceId)
    if (adapter === undefined) return
    cache.delete(instanceId)
    for (const threadId of options.threadIds?.() ?? [MAIN_THREAD_ID]) {
      void adapter.close(threadId).catch(() => undefined)
    }
  }

  return {
    resolve(instanceId) {
      const cached = cache.get(instanceId)
      if (cached !== undefined) return cached
      const descriptor =
        options.settings.instance?.(instanceId) ??
        defaultInstanceDescriptors(options.settings).find(
          (candidate) => candidate.instanceId === instanceId,
        )
      if (descriptor === undefined) return undefined
      const adapter = createAdapterForInstance(descriptor.driver, descriptor.instanceId, options)
      cache.set(instanceId, adapter)
      return adapter
    },
    beginTurn(instanceId) {
      activeTurns.set(instanceId, (activeTurns.get(instanceId) ?? 0) + 1)
    },
    endTurn(instanceId) {
      const remaining = (activeTurns.get(instanceId) ?? 0) - 1
      if (remaining > 0) {
        activeTurns.set(instanceId, remaining)
        return
      }
      activeTurns.delete(instanceId)
      if (pendingRetire.delete(instanceId)) drop(instanceId)
    },
    retire(instanceId) {
      if ((activeTurns.get(instanceId) ?? 0) > 0) {
        pendingRetire.add(instanceId)
        return
      }
      drop(instanceId)
    },
  }
}
