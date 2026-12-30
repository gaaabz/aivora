import { homedir } from "node:os"
import { join } from "node:path"
import type {
  ProviderAuthStatus,
  ProviderCompatibility,
  ProviderHealth,
  ProviderStatus,
  UsageLimitWindow,
} from "@aivora/contracts"
import {
  buildModelCatalog,
  DETECTED_PROVIDER_IDS,
  type DetectedProviderId,
  PROVIDER_MANIFEST,
  type ProviderManifestEntry,
  type ReportedModel,
  type VersionBand,
} from "./catalog.ts"
import type { ClaudeDeps } from "./claude/claude-adapter.ts"
import { claudeExecutable, claudeExtraArgs } from "./claude/claude-options.ts"
import { probeClaudeAuth } from "./claude/claude-probe.ts"
import { probeCodexAuth, probeCodexModels } from "./codex/codex-probe.ts"
import {
  defaultInstanceDescriptors,
  type ProviderInstanceDescriptor,
  reconcileInstances,
} from "./instance-registry.ts"
import {
  applyCustomModels,
  composeProviderModels,
  deleteLastGood,
  readLastGood,
  writeLastGood,
} from "./model-composition.ts"
import { createModelManifestSource, type ModelManifestSource } from "./model-manifest.ts"
import {
  probeVersion,
  satisfiesRange,
  type VersionProbeOptions,
  type VersionProbeResult,
} from "./probe-cli.ts"
import {
  createProviderSettingsStore,
  type ProviderSettingsStore,
  providerDisabledMessage,
} from "./settings-store.ts"
import { createUsageStore } from "./usage-store.ts"

export type { DetectedProviderId, ReportedModel }

export const PROBE_TIMEOUTS_MS: Readonly<
  Record<DetectedProviderId, { readonly version: number; readonly session: number }>
> = {
  claude: { version: 20_000, session: 25_000 },
  codex: { version: 4_000, session: 20_000 },
}

export const CLAUDE_AUTH_PROBE_TIMEOUT_MS = 40_000
export const CLAUDE_AUTH_PROBE_MAX_ATTEMPTS = 2

export const RECHECK_AFTER_READY_MS = 5 * 60_000
export const RECHECK_AFTER_FAILURE_MS = 30_000

export function probeTimeoutEnvName(providerId: DetectedProviderId): string {
  return `AIVORA_${providerId.toUpperCase()}_PROBE_TIMEOUT_MS`
}

export function effectiveProbeTimeout(
  defaultMs: number,
  providerId: DetectedProviderId,
  env: Record<string, string | undefined>,
): number {
  const raw = env[probeTimeoutEnvName(providerId)]?.trim()
  if (raw === undefined || !/^\d+$/.test(raw)) return defaultMs
  return Math.max(defaultMs, Number(raw))
}

export type VersionProber = (
  command: string,
  options: VersionProbeOptions,
) => Promise<VersionProbeResult>

export type AuthProbeUnknownReason = "timeout" | "load-failed" | "init-failed" | "no-account"

export type AuthProbeResult =
  | {
      readonly status: "authenticated"
      readonly accountLabel?: string
      readonly models?: readonly ReportedModel[]
      readonly limits?: readonly UsageLimitWindow[]
    }
  | { readonly status: "unauthenticated"; readonly message?: string }
  | {
      readonly status: "unknown"
      readonly reason?: AuthProbeUnknownReason
      readonly message?: string
    }

export interface ProbeContext {
  readonly binaryPath: string
  readonly version: string | null
  readonly refreshModels: boolean
  readonly signal: AbortSignal
  readonly env: Record<string, string | undefined>
  readonly launchArgs: readonly string[]
}

export interface ProviderProbe {
  probeAuth(context: ProbeContext): Promise<AuthProbeResult>
  probeModels?(context: ProbeContext): Promise<readonly ReportedModel[]>
}

export interface ProviderRegistryOptions {
  readonly binaries?: Partial<Record<DetectedProviderId, string>>
  readonly disabled?: readonly string[]
  readonly settings?: ProviderSettingsStore
  readonly env?: Record<string, string | undefined>
  readonly versionTimeoutMs?: number
  readonly sessionProbeTimeoutMs?: number
  readonly authProbeTimeoutMs?: number
  readonly now?: () => Date
  readonly claude?: ClaudeDeps
  readonly versionProbe?: VersionProber
  readonly modelManifest?: ModelManifestSource
  readonly dataDir?: string
}

export interface RefreshOptions {
  readonly refreshModels?: boolean
}

export interface ProviderRegistry {
  readonly settings: ProviderSettingsStore
  list(): Promise<ProviderStatus[]>
  refresh(instanceId?: string, options?: RefreshOptions): Promise<ProviderStatus[]>
  registerProbe(instanceId: string, probe: ProviderProbe): void
  reconcile(): Promise<ProviderStatus[]>
  descriptors(): ProviderInstanceDescriptor[]
  subscribeStatus(listener: (status: ProviderStatus) => void): () => void
  recordLimits(instanceId: string, limits: readonly UsageLimitWindow[]): void
}

export const MAX_CONCURRENT_PROBES = 2

export function isDetectedProviderId(value: unknown): value is DetectedProviderId {
  return typeof value === "string" && (DETECTED_PROVIDER_IDS as readonly string[]).includes(value)
}

function notFoundMessage(entry: ProviderManifestEntry): string {
  return `No se encontró ${entry.cliName} (\`${entry.binary}\`). Instálalo o indica su ruta en Ajustes › Proveedores.`
}

function failedMessage(entry: ProviderManifestEntry, timedOut: boolean): string {
  return timedOut
    ? `${entry.cliName} está instalado, pero tardó demasiado en responder. ${RETRY_ADVICE}`
    : `${entry.cliName} está instalado, pero no se pudo ejecutar. Reinstálalo o revisa su ruta en Ajustes si el aviso continúa.`
}

const RETRY_ADVICE = "Puedes enviar mensajes; Aivora volverá a comprobarlo en unos segundos."

const LOAD_FAILED_ADVICE =
  "Claude no podrá responder hasta que se cargue; Aivora volverá a comprobarlo en unos segundos."

const UNVERIFIED_CAUSES: Readonly<Record<AuthProbeUnknownReason, string>> = {
  timeout: "la comprobación tardó demasiado",
  "load-failed": "no se pudo cargar el SDK de Claude",
  "init-failed": "la CLI no llegó a arrancar",
  "no-account": "la CLI no informó de ninguna cuenta",
}

function unverifiedAuthMessage(
  entry: ProviderManifestEntry,
  reason: AuthProbeUnknownReason | undefined,
  configDirSuffix: string,
): string {
  const cause = reason === undefined ? "" : `: ${UNVERIFIED_CAUSES[reason]}`
  const advice = reason === "load-failed" ? LOAD_FAILED_ADVICE : RETRY_ADVICE
  return `No se pudo comprobar la sesión de ${entry.displayName}${cause}. ${advice}${configDirSuffix}`
}

function claudeConfigDirSuffix(driver: DetectedProviderId, homeDir: string): string {
  if (driver !== "claude") return ""
  const normalize = (path: string): string =>
    process.platform === "win32"
      ? path.replaceAll("\\", "/").toLowerCase()
      : path.replaceAll("\\", "/")
  if (normalize(homeDir) === normalize(join(homedir(), ".claude"))) return ""
  return ` Carpeta de configuración en uso (CLAUDE_CONFIG_DIR): \`${homeDir}\`.`
}

function minimumOf(range: string | undefined): string | undefined {
  return range === undefined ? undefined : /(\d+\.\d+\.\d+)/.exec(range)?.[1]
}

export function classifyVersion(
  providerId: DetectedProviderId,
  version: string,
): ProviderCompatibility {
  const entry = PROVIDER_MANIFEST[providerId]
  const bands: readonly VersionBand[] = ["supported", "graceful", "unsupported", "broken"]
  const band = bands.find((name) => {
    const range = entry.versions[name]
    return range !== undefined && satisfiesRange(version, range)
  })
  const upgrade = minimumOf(entry.versions.recommended ?? entry.versions.supported)
  const advice = upgrade === undefined ? "" : ` Actualiza a la versión ${upgrade} o posterior.`
  if (band === "broken") {
    return {
      status: "broken",
      message: `${entry.cliName} v${version} no es compatible con Aivora.${advice}`,
    }
  }
  if (band === "unsupported" || band === undefined) {
    return {
      status: "unsupported",
      message: `${entry.cliName} v${version} no está soportado por Aivora.${advice}`,
    }
  }
  return { status: band }
}

function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T | undefined> {
  const controller = new AbortController()
  return new Promise<T | undefined>((resolve) => {
    const timer = setTimeout(() => {
      controller.abort()
      resolve(undefined)
    }, timeoutMs)
    timer.unref?.()
    run(controller.signal).then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      },
    )
  })
}

function withRetryTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  maxAttempts: number,
  shouldRetry: (value: T) => boolean,
  failureValue: (kind: "timeout" | "error") => T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    let attempt = 0
    const startAttempt = (): void => {
      attempt += 1
      const controller = new AbortController()
      let settled = false
      const finish = (kind: "value" | "timeout" | "error", value?: T): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (
          attempt < maxAttempts &&
          (kind !== "value" || (value !== undefined && shouldRetry(value)))
        ) {
          startAttempt()
          return
        }
        resolve(kind === "value" ? (value as T) : failureValue(kind))
      }
      const timer = setTimeout(() => {
        controller.abort()
        finish("timeout")
      }, timeoutMs)
      timer.unref?.()
      try {
        Promise.resolve(run(controller.signal)).then(
          (value) => finish("value", value),
          () => finish("error"),
        )
      } catch {
        finish("error")
      }
    }
    startAttempt()
  })
}

function codexProbe(): ProviderProbe {
  const probeOptions = (context: ProbeContext) => ({
    binaryPath: context.binaryPath,
    signal: context.signal,
    env: context.env,
    launchArgs: context.launchArgs,
  })
  return {
    probeAuth: (context) => probeCodexAuth(probeOptions(context)),
    probeModels: (context) => probeCodexModels(probeOptions(context)),
  }
}

function claudeProbe(deps: ClaudeDeps): ProviderProbe {
  return {
    async probeAuth(context) {
      const executable = claudeExecutable(context.binaryPath, context.env)
      const result = await probeClaudeAuth({
        ...deps,
        env: context.env,
        extraArgs: claudeExtraArgs(context.launchArgs),
        signal: context.signal,
        ...(executable === undefined ? {} : { executable }),
      })
      if (result.auth === "unauthenticated") return { status: "unauthenticated" }
      if (result.auth !== "authenticated") {
        return {
          status: "unknown",
          ...(result.unknownReason === undefined ? {} : { reason: result.unknownReason }),
        }
      }
      return {
        status: "authenticated",
        ...(result.subscriptionType === undefined ? {} : { accountLabel: result.subscriptionType }),
        ...(result.models === undefined ? {} : { models: result.models }),
        ...(result.limits === undefined ? {} : { limits: result.limits }),
      }
    },
  }
}

export function createProviderRegistry(options: ProviderRegistryOptions = {}): ProviderRegistry {
  const now = options.now ?? (() => new Date())
  const settings =
    options.settings ??
    createProviderSettingsStore({
      defaults: {
        ...(options.binaries === undefined ? {} : { binaries: options.binaries }),
        ...(options.disabled === undefined ? {} : { disabled: options.disabled }),
      },
    })
  const probes = new Map<string, ProviderProbe>([
    ["claude", claudeProbe(options.claude ?? {})],
    ["codex", codexProbe()],
  ])
  const probeEnv = options.env ?? process.env
  const versionProbe = options.versionProbe ?? probeVersion
  const manifestSource = options.modelManifest ?? createModelManifestSource({ env: probeEnv })
  const envDataDir = probeEnv.AIVORA_DATA_DIR?.trim()
  const dataDir =
    options.dataDir ?? (envDataDir === undefined || envDataDir === "" ? undefined : envDataDir)
  const usage = createUsageStore(dataDir, now)
  const customsOf = (instanceId: string) =>
    settings.view().instances?.[instanceId]?.config?.customModels ?? []
  const lastReported = new Map<string, readonly ReportedModel[] | undefined>()
  const cache = new Map<string, ProviderStatus>()
  const verifiedWith = new Map<string, string>()
  const unconfirmed = new Set<string>()
  const rechecks = new Map<string, ReturnType<typeof setTimeout>>()
  const inFlight = new Map<
    string,
    { readonly promise: Promise<ProviderStatus>; readonly signature: string }
  >()
  const statusListeners = new Set<(status: ProviderStatus) => void>()
  let knownDescriptors = new Map<string, ProviderInstanceDescriptor>()
  let probeRunning = 0
  const probeWaiters: Array<() => void> = []

  function descriptors(): ProviderInstanceDescriptor[] {
    return defaultInstanceDescriptors(settings)
  }

  function descriptorOf(instanceId: string): ProviderInstanceDescriptor | undefined {
    return descriptors().find((descriptor) => descriptor.instanceId === instanceId)
  }

  function probeFor(descriptor: ProviderInstanceDescriptor): ProviderProbe | undefined {
    return probes.get(descriptor.instanceId) ?? probes.get(descriptor.driver)
  }

  function notifyStatus(status: ProviderStatus): void {
    for (const listener of statusListeners) {
      try {
        listener(status)
      } catch {}
    }
  }

  async function withProbeSlot<T>(run: () => Promise<T>): Promise<T> {
    while (probeRunning >= MAX_CONCURRENT_PROBES) {
      await new Promise<void>((resolve) => probeWaiters.push(resolve))
    }
    probeRunning += 1
    try {
      return await run()
    } finally {
      probeRunning -= 1
      probeWaiters.shift()?.()
    }
  }

  manifestSource.onChange((manifest) => {
    for (const [instanceId, cached] of [...cache.entries()]) {
      const driver = cached.id as DetectedProviderId
      const customs = customsOf(instanceId)
      const composed = composeProviderModels({
        providerId: driver,
        version: cached.version,
        reported: lastReported.get(instanceId),
        customModels: customs,
        manifest,
        nowMs: now().getTime(),
      })
      let models = composed.models
      let retained = cached.modelsRetained === true
      if (composed.discoveryOk) {
        retained = false
        if (descriptorOf(instanceId) !== undefined) {
          writeLastGood(
            dataDir,
            instanceId,
            cached.enabled,
            models.filter((model) => model.isCustom !== true),
          )
        }
      } else if (retained) {
        models = applyCustomModels(
          cached.models.filter((model) => model.isCustom !== true),
          customs,
          driver === "codex",
        )
      }
      const next: Record<string, unknown> = { ...cached, models }
      if (retained) next.modelsRetained = true
      else delete next.modelsRetained
      if (composed.modelsUpdateRequired.length > 0)
        next.modelsUpdateRequired = composed.modelsUpdateRequired
      else delete next.modelsUpdateRequired
      if (manifest.updatedAtMs > 0)
        next.modelCatalogUpdatedAt = new Date(manifest.updatedAtMs).toISOString()
      if (
        JSON.stringify(models) === JSON.stringify(cached.models) &&
        JSON.stringify(next.modelsUpdateRequired) === JSON.stringify(cached.modelsUpdateRequired) &&
        next.modelsRetained === cached.modelsRetained
      )
        continue
      cache.set(instanceId, next as unknown as ProviderStatus)
    }
  })

  const snapshot = (): ProviderStatus[] =>
    descriptors().flatMap((descriptor) => {
      const status = cache.get(descriptor.instanceId)
      if (status === undefined) return []
      const known = usage.get(descriptor.instanceId)
      return [known === undefined ? status : { ...status, usage: known }]
    })

  async function check(instanceId: string, refreshModels: boolean): Promise<ProviderStatus> {
    const descriptor = descriptorOf(instanceId)
    const driver = descriptor?.driver ?? (instanceId as DetectedProviderId)
    const entry = PROVIDER_MANIFEST[driver]
    const base = {
      id: driver,
      instanceId,
      ...(descriptor?.accentColor === undefined ? {} : { accentColor: descriptor.accentColor }),
      continuationKey: descriptor?.continuationKey ?? `${driver}:instance:${instanceId}`,
      displayName: descriptor?.displayName ?? entry.displayName,
      supportedRuntimeModes: entry.supportedRuntimeModes,
      reportsContextWindow: entry.reportsContextWindow,
    }
    const finish = (
      fields: Omit<ProviderStatus, keyof typeof base | "checkedAt">,
    ): ProviderStatus => {
      const updatedAtMs = manifestSource.current().updatedAtMs
      return {
        ...base,
        ...fields,
        checkedAt: now().toISOString(),
        ...(updatedAtMs > 0 ? { modelCatalogUpdatedAt: new Date(updatedAtMs).toISOString() } : {}),
      }
    }

    const config = settings.runtime(instanceId, probeEnv)
    if (!config.enabled) {
      lastReported.set(instanceId, undefined)
      return finish({
        enabled: false,
        installed: false,
        version: null,
        status: "warning",
        auth: "unknown",
        message: providerDisabledMessage(base.displayName),
        models: buildModelCatalog(driver, null, undefined, manifestSource.current()),
      })
    }

    if (refreshModels) {
      await manifestSource.refresh("force")
    } else {
      void manifestSource.refresh("background")
    }

    const command = config.command
    const signature = JSON.stringify([command, config.launchArgs, config.homeDir, config.env])
    const cached = cache.get(instanceId)
    const verified =
      cached?.auth === "authenticated" && verifiedWith.get(instanceId) === signature
        ? cached
        : undefined
    unconfirmed.delete(instanceId)
    const probed: VersionProbeResult = await versionProbe(command, {
      env: config.env,
      timeoutMs:
        options.versionTimeoutMs ??
        effectiveProbeTimeout(PROBE_TIMEOUTS_MS[driver].version, driver, probeEnv),
    })
    if (probed.kind === "failed" && verified !== undefined) {
      unconfirmed.add(instanceId)
      return {
        ...verified,
        ...base,
        models: applyCustomModels(
          verified.models.filter((model) => model.isCustom !== true),
          customsOf(instanceId),
          driver === "codex",
        ),
      }
    }
    if (probed.kind !== "ok") {
      lastReported.set(instanceId, undefined)
      return finish({
        enabled: true,
        installed: probed.kind !== "missing",
        version: null,
        status: probed.kind === "failed" ? "warning" : "error",
        auth: "unknown",
        message:
          probed.kind === "missing"
            ? notFoundMessage(entry)
            : failedMessage(entry, probed.timedOut),
        models: buildModelCatalog(driver, null, undefined, manifestSource.current()),
      })
    }

    const version = probed.version
    const compatibility = version === null ? undefined : classifyVersion(driver, version)
    const probe = descriptor === undefined ? probes.get(instanceId) : probeFor(descriptor)
    const timeoutMs =
      options.sessionProbeTimeoutMs ??
      effectiveProbeTimeout(PROBE_TIMEOUTS_MS[driver].session, driver, probeEnv)
    const authTimeoutMs =
      options.authProbeTimeoutMs ??
      (driver === "claude" && options.sessionProbeTimeoutMs === undefined
        ? effectiveProbeTimeout(CLAUDE_AUTH_PROBE_TIMEOUT_MS, driver, probeEnv)
        : timeoutMs)
    const context = (signal: AbortSignal): ProbeContext => ({
      binaryPath: command,
      version,
      refreshModels,
      signal,
      env: config.env,
      launchArgs: config.launchArgs,
    })
    const maxAuthAttempts = driver === "claude" ? CLAUDE_AUTH_PROBE_MAX_ATTEMPTS : 1
    const authPromise: Promise<AuthProbeResult | undefined> =
      probe === undefined
        ? Promise.resolve(undefined)
        : withRetryTimeout<AuthProbeResult>(
            (signal) => probe.probeAuth(context(signal)),
            authTimeoutMs,
            maxAuthAttempts,
            (value) => value.status === "unknown",
            (kind) => ({
              status: "unknown",
              ...(driver === "claude"
                ? {
                    reason: kind === "timeout" ? ("timeout" as const) : ("init-failed" as const),
                  }
                : {}),
            }),
          )
    const [authResult, listed] = await Promise.all([
      authPromise,
      probe?.probeModels === undefined
        ? Promise.resolve(undefined)
        : withTimeout(
            (signal) =>
              (probe.probeModels as NonNullable<typeof probe.probeModels>)(context(signal)),
            timeoutMs,
          ),
    ])

    const reported =
      listed ?? (authResult?.status === "authenticated" ? authResult.models : undefined)
    lastReported.set(instanceId, reported)

    if (descriptorOf(instanceId) !== undefined) {
      if (authResult?.status === "unauthenticated") usage.replace(instanceId, [])
      else if (authResult?.status === "authenticated" && authResult.limits !== undefined) {
        usage.replace(instanceId, authResult.limits)
      }
    }

    let status: ProviderHealth
    let auth: ProviderAuthStatus
    let message: string | undefined
    const configDirSuffix = claudeConfigDirSuffix(driver, config.homeDir)
    const kept = authResult === undefined || authResult.status === "unknown" ? verified : undefined
    if (kept !== undefined) {
      unconfirmed.add(instanceId)
      status = "ready"
      auth = "authenticated"
      message = kept.status === "ready" ? kept.message : undefined
    } else if (authResult === undefined || authResult.status === "unknown") {
      status = "warning"
      auth = "unknown"
      message =
        authResult?.message !== undefined
          ? `${authResult.message}${configDirSuffix}`
          : unverifiedAuthMessage(entry, authResult?.reason, configDirSuffix)
    } else if (authResult.status === "unauthenticated") {
      status = "error"
      auth = "unauthenticated"
      message = `${authResult.message ?? entry.unauthenticatedMessage}${configDirSuffix}`
    } else {
      status = "ready"
      auth = "authenticated"
      message = authResult.accountLabel
      verifiedWith.set(instanceId, signature)
    }

    if (compatibility?.status === "broken") {
      status = "error"
      message = compatibility.message
    } else if (compatibility?.status === "unsupported" && status === "ready") {
      status = "warning"
      message = compatibility.message
    }

    const customs = customsOf(instanceId)
    const composed = composeProviderModels({
      providerId: driver,
      version,
      reported,
      customModels: customs,
      manifest: manifestSource.current(),
      nowMs: now().getTime(),
    })
    let models = composed.models
    let retained = false
    if (composed.discoveryOk) {
      if (descriptorOf(instanceId) !== undefined) {
        writeLastGood(
          dataDir,
          instanceId,
          true,
          models.filter((model) => model.isCustom !== true),
        )
      }
    } else {
      const previous = cache.get(instanceId)?.models.filter((model) => model.isCustom !== true)
      if (previous !== undefined && previous.length > 0) {
        models = applyCustomModels(previous, customs, driver === "codex")
        retained = true
      } else {
        const stored = readLastGood(dataDir, instanceId, true)
        if (stored !== undefined) {
          models = applyCustomModels(stored, customs, driver === "codex")
          retained = true
        }
      }
    }
    const finalMessage = message ?? composed.updateMessage

    const checked = finish({
      enabled: true,
      installed: true,
      version,
      status,
      auth,
      ...(finalMessage === undefined ? {} : { message: finalMessage }),
      ...(compatibility === undefined ? {} : { compatibility }),
      models,
      ...(retained ? { modelsRetained: true } : {}),
      ...(composed.modelsUpdateRequired.length > 0
        ? { modelsUpdateRequired: composed.modelsUpdateRequired }
        : {}),
    })
    return kept === undefined ? checked : { ...checked, checkedAt: kept.checkedAt }
  }

  function scheduleRecheck(instanceId: string, status: ProviderStatus): void {
    clearTimeout(rechecks.get(instanceId))
    rechecks.delete(instanceId)
    if (!status.enabled) return
    const confirmed = status.status === "ready" && !unconfirmed.has(instanceId)
    const delay = confirmed ? RECHECK_AFTER_READY_MS : RECHECK_AFTER_FAILURE_MS
    const timer = setTimeout(() => {
      rechecks.delete(instanceId)
      void refreshOne(instanceId, false)
    }, delay)
    timer.unref?.()
    rechecks.set(instanceId, timer)
  }

  function refreshOne(instanceId: string, refreshModels: boolean): Promise<ProviderStatus> {
    const signature = JSON.stringify(settings.runtime(instanceId, probeEnv))
    const running = inFlight.get(instanceId)
    if (running !== undefined && running.signature === signature) return running.promise
    const start = (): Promise<ProviderStatus> =>
      withProbeSlot(() => check(instanceId, refreshModels))
        .then((status) => {
          if (descriptorOf(instanceId) === undefined) return status
          cache.set(instanceId, status)
          scheduleRecheck(instanceId, status)
          notifyStatus(status)
          return status
        })
        .finally(() => {
          if (inFlight.get(instanceId) === entry) inFlight.delete(instanceId)
        })
    const promise = running === undefined ? start() : running.promise.then(start, start)
    const entry = { promise, signature }
    inFlight.set(instanceId, entry)
    return promise
  }

  async function reconcile(): Promise<ProviderStatus[]> {
    const current = descriptors()
    const previous = [...knownDescriptors.values()]
    const diff = reconcileInstances(previous, current)
    knownDescriptors = new Map(current.map((descriptor) => [descriptor.instanceId, descriptor]))
    for (const removed of diff.removed) {
      cache.delete(removed.instanceId)
      lastReported.delete(removed.instanceId)
      verifiedWith.delete(removed.instanceId)
      unconfirmed.delete(removed.instanceId)
      clearTimeout(rechecks.get(removed.instanceId))
      rechecks.delete(removed.instanceId)
      inFlight.delete(removed.instanceId)
      deleteLastGood(dataDir, removed.instanceId)
    }
    for (const { instanceId } of [...diff.removed, ...diff.executionChanged]) {
      usage.replace(instanceId, [])
    }
    for (const changed of diff.presentationChanged) {
      const cached = cache.get(changed.instanceId)
      if (cached === undefined) continue
      const next: ProviderStatus = {
        ...cached,
        displayName: changed.displayName,
        ...(changed.accentColor === undefined ? {} : { accentColor: changed.accentColor }),
      }
      if (changed.accentColor === undefined) delete (next as { accentColor?: string }).accentColor
      cache.set(changed.instanceId, next)
      notifyStatus(next)
    }
    const toProbe = [...diff.added, ...diff.executionChanged].map(
      (descriptor) => descriptor.instanceId,
    )
    await Promise.all(toProbe.map((instanceId) => refreshOne(instanceId, false)))
    return snapshot()
  }

  if (typeof settings.subscribe === "function") {
    settings.subscribe(() => {
      void reconcile()
    })
  }

  return {
    settings,
    descriptors,
    subscribeStatus(listener) {
      statusListeners.add(listener)
      return () => {
        statusListeners.delete(listener)
      }
    },
    recordLimits(instanceId, limits) {
      if (descriptorOf(instanceId) !== undefined) usage.merge(instanceId, limits)
    },
    reconcile,
    async list() {
      void manifestSource.refresh("onDemand")
      if (knownDescriptors.size === 0) {
        knownDescriptors = new Map(
          descriptors().map((descriptor) => [descriptor.instanceId, descriptor]),
        )
      }
      const missing = descriptors()
        .map((descriptor) => descriptor.instanceId)
        .filter((instanceId) => !cache.has(instanceId))
      await Promise.all(missing.map((instanceId) => refreshOne(instanceId, false)))
      return snapshot()
    },
    async refresh(instanceId, refreshOptions = {}) {
      const all = descriptors().map((descriptor) => descriptor.instanceId)
      if (instanceId !== undefined && !all.includes(instanceId)) {
        throw new Error(`unknown provider instance: ${instanceId}`)
      }
      const ids = instanceId === undefined ? all : [instanceId]
      await Promise.all(ids.map((id) => refreshOne(id, refreshOptions.refreshModels === true)))
      return snapshot()
    },
    registerProbe(instanceId, probe) {
      probes.set(instanceId, probe)
      cache.delete(instanceId)
    },
  }
}
