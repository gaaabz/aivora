import {
  type ProviderInstanceConfig,
  type ProviderSettingsProviderId,
  resolveProviderInstanceDisplayName,
  validAccentColor,
} from "@aivora/contracts"
import { type DetectedProviderId, PROVIDER_MANIFEST } from "./catalog.ts"
import { instanceContinuationKey, resolveInstanceHomeDir } from "./instance-environment.ts"
import type { ProviderInstanceDescriptor, ProviderSettingsSource } from "./settings-store.ts"

export type { ProviderInstanceDescriptor }

export interface InstanceReconciliation {
  readonly added: ProviderInstanceDescriptor[]
  readonly removed: ProviderInstanceDescriptor[]
  readonly presentationChanged: ProviderInstanceDescriptor[]
  readonly executionChanged: ProviderInstanceDescriptor[]
}

export function defaultInstanceDescriptors(
  settings?: ProviderSettingsSource,
): ProviderInstanceDescriptor[] {
  if (settings?.instances !== undefined) return settings.instances()
  const descriptors: ProviderInstanceDescriptor[] = []
  for (const driver of ["claude", "codex"] as DetectedProviderId[]) {
    const runtime = settings?.runtime(driver)
    descriptors.push({
      instanceId: driver,
      driver,
      displayName: runtime?.displayName ?? PROVIDER_MANIFEST[driver].displayName,
      ...(runtime?.accentColor === undefined ? {} : { accentColor: runtime.accentColor }),
      enabled: runtime?.enabled ?? true,
      isDefault: true,
      continuationKey:
        runtime?.continuationKey ??
        instanceContinuationKey(driver, resolveInstanceHomeDir(driver, { baseEnv: process.env })),
    })
  }
  return descriptors
}

export function descriptorForEntry(
  instanceId: string,
  entry: ProviderInstanceConfig,
  homeDir: string,
  baseEnv: Record<string, string | undefined>,
): ProviderInstanceDescriptor {
  const driver = entry.driver as DetectedProviderId
  return {
    instanceId,
    driver,
    displayName: resolveProviderInstanceDisplayName({
      driver: entry.driver as ProviderSettingsProviderId,
      driverDisplayName: PROVIDER_MANIFEST[driver].displayName,
      instanceId,
      displayName: entry.displayName,
    }),
    ...(validAccentColor(entry.accentColor) === undefined
      ? {}
      : { accentColor: validAccentColor(entry.accentColor) }),
    enabled: entry.enabled ?? true,
    isDefault: instanceId === driver,
    entry,
    continuationKey: instanceContinuationKey(
      driver,
      resolveInstanceHomeDir(driver, {
        homePath: entry.config?.homePath,
        variables: entry.environment,
        baseEnv,
        homeDir,
      }),
    ),
  }
}

function executionSignature(descriptor: ProviderInstanceDescriptor): string {
  const entry = descriptor.entry
  return JSON.stringify([
    descriptor.driver,
    descriptor.enabled,
    descriptor.continuationKey,
    entry?.config?.binaryPath ?? null,
    entry?.config?.homePath ?? null,
    entry?.config?.launchArgs ?? null,
    (entry?.config?.customModels ?? []).map((model) => [model.slug, model.name]),
    (entry?.environment ?? []).map((variable) => [
      variable.name,
      variable.sensitive,
      variable.sensitive ? "<secret>" : (variable.value ?? ""),
    ]),
  ])
}

export function reconcileInstances(
  previous: readonly ProviderInstanceDescriptor[],
  next: readonly ProviderInstanceDescriptor[],
): InstanceReconciliation {
  const before = new Map(previous.map((descriptor) => [descriptor.instanceId, descriptor]))
  const after = new Map(next.map((descriptor) => [descriptor.instanceId, descriptor]))
  const added: ProviderInstanceDescriptor[] = []
  const removed: ProviderInstanceDescriptor[] = []
  const presentationChanged: ProviderInstanceDescriptor[] = []
  const executionChanged: ProviderInstanceDescriptor[] = []
  for (const descriptor of next) {
    const prior = before.get(descriptor.instanceId)
    if (prior === undefined) {
      added.push(descriptor)
      continue
    }
    if (executionSignature(prior) !== executionSignature(descriptor)) {
      executionChanged.push(descriptor)
    } else if (
      prior.displayName !== descriptor.displayName ||
      prior.accentColor !== descriptor.accentColor
    ) {
      presentationChanged.push(descriptor)
    }
  }
  for (const descriptor of previous) {
    if (!after.has(descriptor.instanceId)) removed.push(descriptor)
  }
  return { added, removed, presentationChanged, executionChanged }
}
