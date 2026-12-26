import { readdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import { delimiter, dirname, join } from "node:path"
import type {
  ProviderSetup,
  ProviderSetupCommand,
  ProviderSetupTask,
  ProviderStatus,
} from "@aivora/contracts"
import {
  type Extract,
  extractWithTar,
  InstallError,
  installArtifacts,
  installFailure,
  isInstalled,
  REMOVE,
} from "../managed-install.ts"
import {
  DETECTED_PROVIDER_IDS,
  type DetectedProviderId,
  PROVIDER_MANIFEST,
} from "../providers/catalog.ts"
import type { EnvMap } from "../providers/instance-environment.ts"
import {
  compareVersions,
  launchCli,
  probeVersion,
  resolveBinary,
  type VersionProbeResult,
} from "../providers/probe-cli.ts"
import type { ProviderRegistry } from "../providers/registry.ts"
import type { LocatedProvider, ProviderSettingsSource } from "../providers/settings-store.ts"
import { readStored, writeStored } from "../stored-file.ts"
import { copyInUsualFolder, ownUpdate } from "./own-copy.ts"
import {
  CODEX_REDIRECT_HOSTS,
  latestRelease,
  PROVIDER_SOURCES,
  PROVIDER_TARGETS,
  type ProviderRelease,
  placeProgram,
  programFile,
} from "./provider-release.ts"
import { type SignIn, startSignIn } from "./provider-sign-in.ts"

export const CHECK_INTERVAL_MS = 60 * 60 * 1000
const CHECK_TIMEOUT_MS = 20_000
const FIRST_RUN_TIMEOUT_MS = 120_000
const OWN_UPDATE_TIMEOUT_MS = 15 * 60_000
const VERSION = /^\d+\.\d+\.\d+$/
const VERSION_FOLDER = /^\d+\.\d+\.\d+(\.tmp)?$/

const BUSY_MESSAGE =
  "Hay una conversación en marcha. Espera a que termine o detenla e inténtalo de nuevo."

interface SetupRecord {
  readonly active?: string
  readonly previous?: string
  readonly latest?: string
  readonly skipped?: string
  readonly bytes?: number
  readonly checkedAt?: string
}

export type RunProgram = (
  program: string,
  args: readonly string[],
  env: EnvMap,
) => Promise<number | null>

export interface ProviderSetupOptions {
  readonly dir?: string
  readonly settings: Pick<ProviderSettingsSource, "runtime">
  readonly registry: Pick<ProviderRegistry, "descriptors" | "refresh" | "subscribeStatus">
  readonly retire: (instanceId: string) => void
  readonly busy: () => boolean
  readonly target?: string
  readonly env?: EnvMap
  readonly fetch?: typeof fetch
  readonly extract?: Extract
  readonly probe?: (program: string) => Promise<VersionProbeResult>
  readonly update?: RunProgram
  readonly signIn?: typeof startSignIn
  readonly now?: () => number
}

export interface ProviderSetupService {
  status(): ProviderSetup[]
  change(command: ProviderSetupCommand): boolean
  start(): void
  close(): Promise<void>
}

export interface ManagedPrograms {
  readonly root: (driver: DetectedProviderId) => string
  active(driver: DetectedProviderId): string | undefined
  locate(driver: DetectedProviderId, env: EnvMap): LocatedProvider | undefined
}

function readRecord(file: string): SetupRecord {
  const stored = readStored(file) ?? {}
  const version = (name: string) => {
    const value = stored[name]
    return typeof value === "string" && VERSION.test(value) ? { [name]: value } : {}
  }
  const { bytes, checkedAt } = stored
  return {
    ...version("active"),
    ...version("previous"),
    ...version("latest"),
    ...version("skipped"),
    ...(typeof bytes === "number" && bytes > 0 ? { bytes } : {}),
    ...(typeof checkedAt === "string" && !Number.isNaN(Date.parse(checkedAt)) ? { checkedAt } : {}),
  }
}

const recordFile = (root: string) => join(root, "installed.json")

export function createManagedPrograms(
  dir: string | undefined,
  target = `${process.platform}-${process.arch}`,
): ManagedPrograms {
  const root = (driver: DetectedProviderId) => join(dir ?? "", "suites", driver)

  function active(driver: DetectedProviderId): string | undefined {
    if (dir === undefined) return undefined
    const { active: version } = readRecord(recordFile(root(driver)))
    if (version === undefined || !isInstalled(join(root(driver), version))) return undefined
    return resolveBinary(join(root(driver), version, programFile(driver, target)), {})
  }

  return {
    root,
    active,
    locate(driver, env) {
      if (resolveBinary(PROVIDER_MANIFEST[driver].binary, env) !== undefined) return undefined
      const own = copyInUsualFolder(driver, env)
      if (own !== undefined) {
        const name = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH"
        const path = [dirname(own), env[name]].filter((part) => part !== undefined).join(delimiter)
        return { command: own, env: { [name]: path } }
      }
      const managed = active(driver)
      return managed === undefined
        ? undefined
        : { command: managed, env: driver === "claude" ? { DISABLE_UPDATES: "1" } : {} }
    },
  }
}

const runOwnUpdate: RunProgram = (program, args, env) =>
  new Promise((resolve, reject) => {
    const child = launchCli(program, args, env, "ignore")
    const timer = setTimeout(() => resolve(null), OWN_UPDATE_TIMEOUT_MS)
    timer.unref()
    child.once("error", reject)
    child.once("exit", resolve)
    child.once("close", () => clearTimeout(timer))
  })

interface Running {
  readonly task: ProviderSetupTask
  readonly stop: AbortController
  readonly done: Promise<void>
  readonly cancellable: boolean
  readonly instanceId?: string
}

interface DriverSetup {
  status(): ProviderSetup
  change(command: ProviderSetupCommand): boolean
  versionSeen(status: ProviderStatus): void
  start(): void
  close(): Promise<void>
}

export function createProviderSetup(
  options: ProviderSetupOptions,
  programs: ManagedPrograms = createManagedPrograms(options.dir, options.target),
): ProviderSetupService {
  const target = options.target ?? `${process.platform}-${process.arch}`
  const doFetch = options.fetch ?? fetch
  const env = options.env ?? process.env
  const probe =
    options.probe ?? ((program) => probeVersion(program, { timeoutMs: FIRST_RUN_TIMEOUT_MS }))
  const now = options.now ?? Date.now
  const closing = new AbortController()
  const supported = options.dir !== undefined && PROVIDER_TARGETS.includes(target)

  function createDriver(driver: DetectedProviderId): DriverSetup {
    const { binary, displayName } = PROVIDER_MANIFEST[driver]
    const root = programs.root(driver)
    const file = recordFile(root)
    const programOf = (version: string) => join(root, version, programFile(driver, target))
    const extract =
      options.extract ??
      (driver === "claude" ? placeProgram(programFile(driver, target)) : extractWithTar(env))

    let record: SetupRecord = supported ? readRecord(file) : {}
    let ownVersion: string | undefined
    let running: Running | undefined
    let signingIn: SignIn | undefined
    let signInUrl: string | undefined
    let percent: number | undefined
    let checking = false
    let error: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    function save(next: SetupRecord): void {
      if (!writeStored(file, JSON.stringify(next))) {
        throw new InstallError("No se pudo guardar la instalación. Revisa el espacio del disco.")
      }
      record = next
    }

    function copy(): { origin: "managed" | "own"; program: string; version?: string } | undefined {
      const located = programs.locate(driver, env)
      const program = resolveBinary(located?.command ?? binary, env)
      if (program === undefined) return undefined
      const { active } = record
      return active !== undefined && program === programs.active(driver)
        ? { origin: "managed", program, version: active }
        : { origin: "own", program, ...(ownVersion === undefined ? {} : { version: ownVersion }) }
    }

    function newer(than: string | undefined): string | undefined {
      const { latest, skipped } = record
      return latest !== undefined &&
        latest !== skipped &&
        than !== undefined &&
        compareVersions(latest, than) > 0
        ? latest
        : undefined
    }

    function refuseWhileBusy(): void {
      if (options.busy()) throw new InstallError(BUSY_MESSAGE)
    }

    async function reload(): Promise<void> {
      const instances = options.registry
        .descriptors()
        .filter((instance) => instance.driver === driver)
      for (const { instanceId } of instances) options.retire(instanceId)
      await Promise.all(instances.map(({ instanceId }) => options.registry.refresh(instanceId)))
    }

    function begin(
      task: ProviderSetupTask,
      failure: string,
      work: (signal: AbortSignal) => Promise<void>,
      { instanceId, cancellable = true }: { instanceId?: string; cancellable?: boolean } = {},
    ): boolean {
      if (running !== undefined || closing.signal.aborted) return false
      const stop = new AbortController()
      const signal = AbortSignal.any([stop.signal, closing.signal])
      error = undefined
      const done = work(signal)
        .catch((cause: unknown) => {
          if (signal.aborted) return
          process.stderr.write(`aivora-backend: ${driver} ${task} failed (${String(cause)})\n`)
          const advice =
            cause instanceof InstallError ? "" : " Revisa el espacio libre y los permisos."
          error = `${failure} ${installFailure(cause)}${advice}`
        })
        .finally(() => {
          running = undefined
          percent = undefined
          signingIn = undefined
          signInUrl = undefined
        })
      running = {
        task,
        stop,
        done,
        cancellable,
        ...(instanceId === undefined ? {} : { instanceId }),
      }
      return true
    }

    async function published(signal: AbortSignal): Promise<ProviderRelease> {
      try {
        return await latestRelease(driver, target, {
          fetch: doFetch,
          signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
        })
      } catch (cause) {
        if (cause instanceof InstallError) throw cause
        throw new InstallError(
          `No se pudo consultar ${PROVIDER_SOURCES[driver]}. Revisa la conexión e inténtalo de nuevo.`,
          { cause },
        )
      }
    }

    async function place(release: ProviderRelease, signal: AbortSignal): Promise<void> {
      const { version, artifact } = release
      percent = 0
      await installArtifacts({
        target: join(root, version),
        version,
        artifacts: [artifact],
        fetch: doFetch,
        redirectHosts: driver === "codex" ? CODEX_REDIRECT_HOSTS : [],
        extract,
        signal,
        onPercent: (value) => {
          percent = value
        },
      })
      percent = undefined
      try {
        signal.throwIfAborted()
        const answer = await probe(programOf(version))
        signal.throwIfAborted()
        if (answer.kind !== "ok" || answer.version !== version) {
          throw new InstallError(
            "El programa descargado no arranca en este equipo. Comprueba que el antivirus no lo bloquea e inténtalo de nuevo.",
          )
        }
      } catch (cause) {
        await rm(join(root, version), REMOVE).catch(() => undefined)
        throw cause
      }
    }

    async function prune(): Promise<void> {
      const kept = [record.active, record.previous]
      let folders: string[] = []
      try {
        folders = readdirSync(root).filter((name) => VERSION_FOLDER.test(name))
      } catch {}
      for (const folder of folders) {
        if (!kept.includes(folder)) await rm(join(root, folder), REMOVE).catch(() => undefined)
      }
    }

    async function install(signal: AbortSignal): Promise<void> {
      const release = await published(signal)
      await place(release, signal)
      save({
        active: release.version,
        latest: release.version,
        bytes: release.artifact.bytes,
        checkedAt: new Date(now()).toISOString(),
      })
      await reload()
      await prune()
    }

    async function updateManaged(from: string, signal: AbortSignal): Promise<void> {
      refuseWhileBusy()
      const release = await published(signal)
      const { version } = release
      if (compareVersions(version, from) <= 0) {
        save({ ...record, latest: version })
        return
      }
      await place(release, signal)
      try {
        refuseWhileBusy()
        save({ ...record, active: version, previous: from, latest: version })
      } catch (cause) {
        await rm(join(root, version), REMOVE).catch(() => undefined)
        throw cause
      }
      await reload()
      await prune()
    }

    async function updateOwn(program: string): Promise<void> {
      refuseWhileBusy()
      const before = ownVersion
      const { env: own, command } = ownUpdate(driver, program)
      const code = await (options.update ?? runOwnUpdate)(program, ["update"], { ...env, ...own })
      await reload()
      if (code !== 0) {
        throw new InstallError(
          `Su actualizador no terminó. Abre una terminal y ejecuta «${command}» para ver la causa.`,
        )
      }
      if (ownVersion === before && record.latest !== undefined) {
        save({ ...record, skipped: record.latest })
        throw new InstallError(
          "Su actualizador terminó sin cambiar de versión: puede que tu copia siga otro canal. Puedes seguir usándola.",
        )
      }
    }

    function update(): boolean {
      const current = copy()
      if (current === undefined) return false
      const { origin, program, version } = current
      if (origin === "managed" && version !== undefined) {
        return begin(
          "update",
          `No se pudo actualizar ${displayName}. Sigues con la versión ${version}.`,
          (signal) => updateManaged(version, signal),
        )
      }
      return (
        ownUpdate(driver, program).automatic &&
        begin("update", `No se pudo actualizar ${displayName}.`, () => updateOwn(program), {
          cancellable: false,
        })
      )
    }

    function signIn(instanceId: string): boolean {
      const config = options.settings.runtime(instanceId, env)
      const program = resolveBinary(config.command, config.env)
      if (config.driver !== driver || program === undefined) return false
      return begin(
        "sign-in",
        `No se pudo iniciar sesión en ${displayName}.`,
        async (signal) => {
          signingIn = (options.signIn ?? startSignIn)({
            driver,
            program,
            env: config.env,
            signal,
            onUrl: (url) => {
              signInUrl = url
            },
          })
          await signingIn.done
          await reload()
        },
        { instanceId },
      )
    }

    function schedule(from: number): void {
      clearTimeout(timer)
      if (closing.signal.aborted) return
      timer = setTimeout(() => void check(false), Math.max(0, from + CHECK_INTERVAL_MS - now()))
      timer.unref()
    }

    async function check(asked: boolean): Promise<void> {
      if (!supported || checking || closing.signal.aborted) return
      checking = true
      if (asked) error = undefined
      try {
        const { version, artifact } = await published(closing.signal)
        save({
          ...record,
          latest: version,
          bytes: artifact.bytes,
          checkedAt: new Date(now()).toISOString(),
        })
      } catch (cause) {
        if (asked) error = `No se pudo buscar una versión nueva. ${installFailure(cause)}`
      } finally {
        checking = false
        schedule(now())
      }
    }

    return {
      status() {
        const current = copy()
        const latest = newer(current?.version)
        const own = current?.origin === "own" ? ownUpdate(driver, current.program) : undefined
        const { bytes, checkedAt } = record
        return {
          driver,
          state: current !== undefined ? "installed" : supported ? "missing" : "unsupported",
          device: target,
          source: PROVIDER_SOURCES[driver],
          checking,
          canUpdate: current?.origin === "managed" || own?.automatic === true,
          ...(current === undefined ? {} : { origin: current.origin }),
          ...(current?.version === undefined ? {} : { version: current.version }),
          ...(latest === undefined ? {} : { latest }),
          ...(bytes === undefined ? {} : { downloadBytes: bytes }),
          ...(checkedAt === undefined ? {} : { checkedAt }),
          ...(own?.command === undefined ? {} : { updateCommand: own.command }),
          ...(running === undefined ? {} : { task: running.task }),
          ...(running?.instanceId === undefined ? {} : { instanceId: running.instanceId }),
          ...(percent === undefined ? {} : { percent }),
          ...(signInUrl === undefined ? {} : { signInUrl }),
          ...(error === undefined ? {} : { error }),
        }
      },
      change(command) {
        switch (command.action) {
          case "install":
            return (
              supported &&
              copy() === undefined &&
              begin("install", `No se pudo instalar ${displayName}.`, install)
            )
          case "update":
            return update()
          case "check":
            void check(true)
            return true
          case "sign-in":
            return signIn(command.instanceId)
          case "code":
            if (signingIn === undefined || signInUrl === undefined) return false
            signInUrl = undefined
            signingIn.sendCode(command.code)
            return true
          case "cancel":
            if (running?.cancellable !== true) return false
            running.stop.abort()
            return true
        }
      },
      versionSeen(status) {
        if (options.settings.runtime(status.instanceId, env).binary === undefined) {
          ownVersion = status.version ?? undefined
        }
      },
      start() {
        if (!supported) return
        void prune()
        const last = Date.parse(record.checkedAt ?? "")
        schedule(Number.isNaN(last) || last > now() ? 0 : last)
      },
      async close() {
        clearTimeout(timer)
        if (running?.cancellable === true) await running.done
      },
    }
  }

  const drivers = {
    claude: createDriver("claude"),
    codex: createDriver("codex"),
  }
  const unsubscribe = options.registry.subscribeStatus((status) => {
    const seen = DETECTED_PROVIDER_IDS.find((driver) => driver === status.id)
    if (seen !== undefined) drivers[seen].versionSeen(status)
  })

  return {
    status: () => DETECTED_PROVIDER_IDS.map((driver) => drivers[driver].status()),
    change: (command) => drivers[command.driver].change(command),
    start() {
      for (const driver of DETECTED_PROVIDER_IDS) drivers[driver].start()
    },
    async close() {
      closing.abort()
      unsubscribe()
      await Promise.all(DETECTED_PROVIDER_IDS.map((driver) => drivers[driver].close()))
    },
  }
}
