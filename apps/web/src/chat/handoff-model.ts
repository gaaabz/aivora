import type {
  HandoffItem,
  ModelSelection,
  ProviderId,
  ProviderStatus,
  TurnItem,
} from "@aivora/contracts"

import { type ChatSelection, providerAvailability } from "./model-picker"
import type { ProviderRunState } from "./provider-state"

export interface HandoffEndpoint {
  readonly providerId: ProviderId
  readonly instanceId?: string
  readonly model?: string
  readonly label: string
}

export interface ResolvedHandoff {
  readonly from: readonly HandoffEndpoint[]
  readonly to: HandoffEndpoint
}

export type PendingHandoff = ResolvedHandoff

function instanceIdOf(selection: ModelSelection): string {
  return selection.instanceId ?? selection.provider
}

export function selectionContinuationKey(
  selection: ModelSelection,
  providers: readonly ProviderStatus[],
): string {
  const found = providers.find((provider) => provider.instanceId === instanceIdOf(selection))
  return found?.continuationKey ?? `instance:${instanceIdOf(selection)}`
}

function endpointOfSelection(
  selection: ModelSelection,
  providers: readonly ProviderStatus[],
): HandoffEndpoint {
  const instanceId = instanceIdOf(selection)
  const provider = providers.find((entry) => entry.instanceId === instanceId)
  const model = provider?.models.find((entry) => entry.slug === selection.model)
  const label =
    model?.name ??
    (selection.model !== "" ? selection.model : undefined) ??
    provider?.displayName ??
    selection.provider
  return {
    providerId: selection.provider,
    ...(selection.instanceId === undefined ? {} : { instanceId: selection.instanceId }),
    ...(selection.model === "" ? {} : { model: selection.model }),
    label,
  }
}

function endpointOfProvider(
  providerId: ProviderId,
  instanceId: string | undefined,
  providers: readonly ProviderStatus[],
): HandoffEndpoint {
  const provider =
    instanceId === undefined
      ? providers.find((entry) => entry.id === providerId)
      : providers.find((entry) => entry.instanceId === instanceId)
  return {
    providerId,
    ...(instanceId === undefined ? {} : { instanceId }),
    label: provider?.displayName ?? providerId,
  }
}

function dedupeEndpoints(endpoints: readonly HandoffEndpoint[]): readonly HandoffEndpoint[] {
  const seen = new Set<string>()
  const result: HandoffEndpoint[] = []
  for (const endpoint of endpoints) {
    const key = `${endpoint.providerId}:${endpoint.instanceId ?? endpoint.providerId}:${endpoint.model ?? ""}:${endpoint.label}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(endpoint)
  }
  return result
}

export function resolveHandoffEndpoints(
  item: HandoffItem,
  providers: readonly ProviderStatus[],
  runSelection?: ModelSelection,
): ResolvedHandoff {
  const fromSelections = item.fromModelSelections ?? []
  const from =
    fromSelections.length > 0
      ? dedupeEndpoints(
          fromSelections.map((selection) => endpointOfSelection(selection, providers)),
        )
      : dedupeEndpoints(
          item.fromProviderIds.map((providerId) =>
            endpointOfProvider(providerId, undefined, providers),
          ),
        )
  const to =
    item.toModel !== undefined
      ? endpointOfSelection(item.toModel, providers)
      : runSelection !== undefined
        ? endpointOfSelection(runSelection, providers)
        : endpointOfProvider(item.toProviderId, undefined, providers)
  return { from, to }
}

function runSelectionFromItem(item: TurnItem): ModelSelection | undefined {
  if (item.type === "handoff") return item.toModel
  if (item.type === "user_message") return item.modelSwitch?.next
  return undefined
}

export function runSelectionOf(
  items: readonly TurnItem[],
  runId: string,
): ModelSelection | undefined {
  let found: ModelSelection | undefined
  for (const item of items) {
    if (item.runId !== runId) continue
    const selection = runSelectionFromItem(item)
    if (selection !== undefined) found = selection
  }
  return found
}

export type SnapshotRunState = ProviderRunState & {
  readonly providerId?: ProviderId
  readonly instanceId?: string
}

function isStarted(run: ProviderRunState): boolean {
  return run.status !== "queued" && run.status !== "preparing"
}

export function lastStartedRunSelection(input: {
  readonly items: readonly TurnItem[]
  readonly runs: Readonly<Record<string, ProviderRunState>>
  readonly runOrder: readonly string[]
}): ModelSelection | undefined {
  for (const runId of [...input.runOrder].reverse()) {
    const run = input.runs[runId]
    if (run === undefined || !isStarted(run)) continue
    const selection = runSelectionOf(input.items, runId)
    if (selection !== undefined) return selection
  }
  return undefined
}

export interface RunOrigin {
  readonly providerId: ProviderId
  readonly instanceId?: string
  readonly model?: string
}

export function lastStartedRunOrigin(input: {
  readonly items: readonly TurnItem[]
  readonly runs: Readonly<Record<string, SnapshotRunState>>
  readonly runOrder: readonly string[]
}): RunOrigin | undefined {
  for (const runId of [...input.runOrder].reverse()) {
    const run = input.runs[runId]
    if (run === undefined || !isStarted(run)) continue
    const evidence = runSelectionOf(input.items, runId)
    if (evidence !== undefined) {
      return {
        providerId: evidence.provider,
        instanceId: evidence.instanceId ?? evidence.provider,
        model: evidence.model,
      }
    }
    if (run.providerId !== undefined) {
      return {
        providerId: run.providerId,
        instanceId: run.instanceId ?? run.providerId,
      }
    }
    return undefined
  }
  return undefined
}

function evidenceSelections(items: readonly TurnItem[]): readonly ModelSelection[] {
  const result: ModelSelection[] = []
  const seen = new Set<string>()
  const push = (selection: ModelSelection): void => {
    const key = `${selection.provider}:${instanceIdOf(selection)}:${selection.model}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(selection)
  }
  for (const item of items) {
    if (item.type === "handoff") {
      for (const selection of item.fromModelSelections ?? []) push(selection)
      if (item.toModel !== undefined) push(item.toModel)
    } else if (item.type === "user_message" && item.modelSwitch !== undefined) {
      push(item.modelSwitch.next)
    }
  }
  return result
}

export interface PendingHandoffInput {
  readonly items: readonly TurnItem[]
  readonly runs: Readonly<Record<string, SnapshotRunState>>
  readonly runOrder: readonly string[]
  readonly draft: ChatSelection
  readonly providers: readonly ProviderStatus[]
}

export function resolvePendingHandoff(input: PendingHandoffInput): PendingHandoff | null {
  if (input.items.length === 0) return null
  const draftInstanceId = input.draft.instanceId ?? input.draft.providerId
  const target = input.providers.find((provider) => provider.instanceId === draftInstanceId)
  if (target === undefined || !providerAvailability(target).usable) return null
  const targetKey = input.draft.continuationKey ?? target.continuationKey
  const startingWithHandoff = input.runOrder.some((runId) => {
    if (input.runs[runId]?.status !== "starting") return false
    return input.items.some((item) => item.runId === runId && item.type === "handoff")
  })
  if (startingWithHandoff) return null
  const lastOrigin = lastStartedRunOrigin(input)
  const originStatus =
    lastOrigin === undefined
      ? undefined
      : input.providers.find(
          (provider) => provider.instanceId === (lastOrigin.instanceId ?? lastOrigin.providerId),
        )
  const hasStartedRun = input.runOrder.some((runId) => {
    const run = input.runs[runId]
    return run !== undefined && isStarted(run)
  })
  if (hasStartedRun && lastOrigin === undefined) return null
  const lastKey =
    lastOrigin === undefined
      ? undefined
      : (originStatus?.continuationKey ??
        selectionContinuationKey(
          {
            provider: lastOrigin.providerId,
            ...(lastOrigin.instanceId === undefined ? {} : { instanceId: lastOrigin.instanceId }),
            model: lastOrigin.model ?? "",
            options: [],
          },
          input.providers,
        ))
  if (lastKey !== undefined && lastKey === targetKey) return null
  const origins = evidenceSelections(input.items).filter(
    (selection) => selectionContinuationKey(selection, input.providers) !== targetKey,
  )
  const lastEndpoint =
    lastOrigin === undefined || lastKey === targetKey
      ? undefined
      : lastOrigin.model === undefined
        ? endpointOfProvider(lastOrigin.providerId, lastOrigin.instanceId, input.providers)
        : endpointOfSelection(
            {
              provider: lastOrigin.providerId,
              ...(lastOrigin.instanceId === undefined ? {} : { instanceId: lastOrigin.instanceId }),
              model: lastOrigin.model,
              options: [],
            },
            input.providers,
          )
  const from = dedupeEndpoints([
    ...origins.map((selection) => endpointOfSelection(selection, input.providers)),
    ...(lastEndpoint === undefined ? [] : [lastEndpoint]),
  ])
  if (from.length === 0) return null
  const to = endpointOfSelection(
    {
      provider: input.draft.providerId,
      ...(input.draft.instanceId === undefined ? {} : { instanceId: input.draft.instanceId }),
      model: input.draft.model,
      options: [],
    },
    input.providers,
  )
  return { from, to }
}
