import type { ProviderId } from "@aivora/contracts"
import type { ProviderAdapter } from "../providers/adapter.ts"
import type { ModelManifestSource } from "../providers/model-manifest.ts"
import type { RequestBroker } from "../providers/request-broker.ts"
import {
  createProviderSettingsStore,
  type ProviderSettingsSource,
} from "../providers/settings-store.ts"
import { createAdapterForInstance, createSessionAdapterManager } from "./instance-adapters.ts"
import type { StateStore } from "./state-store.ts"

export interface SessionAdaptersOptions {
  readonly broker: RequestBroker
  readonly store: StateStore
  readonly codexEnv?: Record<string, string | undefined>
  readonly settings?: ProviderSettingsSource
  readonly modelManifest?: ModelManifestSource
  readonly acpDelegate?: ProviderAdapter
}

export function createSessionAdapters(
  options: SessionAdaptersOptions,
): Partial<Record<ProviderId, ProviderAdapter>> {
  const settings = options.settings ?? createProviderSettingsStore()
  const shared = {
    broker: options.broker,
    store: options.store,
    settings,
    ...(options.codexEnv === undefined ? {} : { codexEnv: options.codexEnv }),
    ...(options.modelManifest === undefined ? {} : { modelManifest: options.modelManifest }),
  }
  return {
    claude: createAdapterForInstance("claude", "claude", shared),
    codex: createAdapterForInstance("codex", "codex", shared),
    ...(options.acpDelegate === undefined
      ? {}
      : {
          acp: createAdapterForInstance("acp", "acp", {
            ...shared,
            acpDelegate: options.acpDelegate,
          }),
        }),
  }
}

export { createSessionAdapterManager }
