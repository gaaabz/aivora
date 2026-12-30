import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs"
import { chmod, copyFile, mkdir, rm } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import type { MemoryStatus, MemoryTask } from "@aivora/contracts"
import { readRecord, writeRecord } from "../database.ts"
import {
  type Extract,
  extractWithTar,
  InstallError,
  installArtifacts,
  installFailure,
  REMOVE,
} from "../managed-install.ts"
import { compareVersions } from "../providers/probe-cli.ts"
import {
  createEngramEngine,
  type EngramEngine,
  type EngramServer,
  type MemoryConnection,
} from "./engram-engine.ts"
import {
  type EngramPins,
  type EngramRelease,
  officialRelease,
  pinnedRelease,
  RELEASE_REDIRECT_HOSTS,
} from "./engram-release.ts"
import { type EngramProgram, findEngram } from "./found-engram.ts"

export const CHECK_INTERVAL_MS = 60 * 60 * 1000
const CHECK_TIMEOUT_MS = 20_000
const STEADY_MS = 60_000
const EXPORT_DELAY_MS = 3_000
const VERSION = /^\d+\.\d+\.\d+$/
const MEMORY_KEY = "memory/memory.json"

const BUSY_MESSAGE =
  "Hay una conversación en marcha. Espera a que termine o detenla e inténtalo de nuevo."
const SILENT_MESSAGE = "La memoria no responde. Pulsa «Reparar»."
const WORKING_MESSAGE = "La memoria está ocupada. Espera a que termine e inténtalo de nuevo."
export const UNAVAILABLE_MESSAGE = "La memoria no está disponible ahora."
const FOLDER_MESSAGE = "La carpeta no existe. Escribe la ruta completa de una carpeta."
const EXPORT_MESSAGE = "No se pudieron copiar los recuerdos en la carpeta de Obsidian."
const BACKUP_REMAINS =
  "No se pudo eliminar la copia guardada de la última actualización, que todavía conserva los datos."
const FILE_REMAINS =
  "El archivo de la memoria puede conservar restos de lo borrado hasta que reutilice ese espacio."
const NOTES_REMAIN = "Las notas de la carpeta de Obsidian no se pudieron actualizar. Bórralas allí."

interface MemoryRecord {
  readonly active?: string
  readonly previous?: string
  readonly declined?: boolean
  readonly checkedAt?: string
  readonly latest?: string
  readonly obsidianFolder?: string
}

export type MemoryUse<T> = (connection: MemoryConnection, signal: AbortSignal) => Promise<T>

export interface MemoryService {
  readonly version: string
  status(): MemoryStatus
  connection(): MemoryConnection | undefined
  installed(): boolean
  ready(): Promise<void>
  use<T>(work: MemoryUse<T>): Promise<T>
  removeProject(project: string): Promise<void>
  purge(): Promise<string | undefined>
  exportSoon(): void
  setObsidianFolder(folder: string | undefined): Promise<string | undefined>
  start(): void
  install(): boolean
  decline(): Promise<void>
  look(): void
  check(): void
  repair(): boolean
  update(): boolean
  close(): Promise<void>
}

export interface MemoryServiceOptions {
  readonly dir?: string
  readonly busy: () => boolean
  readonly target?: string
  readonly pins?: EngramPins
  readonly fetch?: typeof fetch
  readonly extract?: Extract
  readonly engine?: (home: string) => EngramEngine
  readonly now?: () => number
  readonly find?: (home: string, signal: AbortSignal) => Promise<EngramProgram | undefined>
}

function storedMemory(root: string): MemoryRecord | undefined {
  const stored = readRecord(root, MEMORY_KEY)
  if (stored === undefined) return undefined
  const version = (name: string) => {
    const value = stored[name]
    return typeof value === "string" && VERSION.test(value) ? { [name]: value } : {}
  }
  const { checkedAt, obsidianFolder } = stored
  return {
    ...version("active"),
    ...version("previous"),
    ...version("latest"),
    ...(stored.declined === true ? { declined: true } : {}),
    ...(typeof checkedAt === "string" && !Number.isNaN(Date.parse(checkedAt)) ? { checkedAt } : {}),
    ...(typeof obsidianFolder === "string" ? { obsidianFolder } : {}),
  }
}

function isFolder(path: string): boolean {
  try {
    return isAbsolute(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

function versionsIn(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder).filter((name) => VERSION.test(name)) : []
}

export function createMemoryService(options: MemoryServiceOptions): MemoryService {
  const target = options.target ?? `${process.platform}-${process.arch}`
  const pinned = pinnedRelease(target, options.pins)
  const doFetch = options.fetch ?? fetch
  const extract = options.extract ?? extractWithTar(process.env)
  const now = options.now ?? Date.now
  const closing = new AbortController()
  const supported = options.dir !== undefined && pinned !== undefined

  const root = options.dir ?? ""
  const programs = join(root, "suites", "engram")
  const home = join(root, "memory", "home")
  const stores = join(root, "memory", "stores")
  if (supported) mkdirSync(home, { recursive: true, mode: 0o700 })
  const engine = (options.engine ?? createEngramEngine)(home)

  const programOf = (version: string) => join(programs, version)
  const binaryOf = (version: string) =>
    join(programOf(version), target.startsWith("win32") ? "engram.exe" : "engram")
  const storeOf = (version: string) => join(stores, version)

  let record: MemoryRecord = supported ? (storedMemory(root) ?? recovered()) : {}
  let server: EngramServer | undefined
  let running:
    | { readonly task: MemoryTask; readonly stop: AbortController; readonly done: Promise<void> }
    | undefined
  let percent: number | undefined
  let checking = false
  let looking: Promise<void> | undefined
  let own: (EngramProgram & { readonly usable: boolean }) | undefined
  let error: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let clients = new AbortController()
  const uses = new Set<Promise<unknown>>()
  let exportTimer: ReturnType<typeof setTimeout> | undefined
  let exporting: Promise<unknown> = Promise.resolve()
  let obsidianError: string | undefined

  function recovered(): MemoryRecord {
    const active = versionsIn(stores)
      .filter((version) => existsSync(join(storeOf(version), "engram.db")))
      .sort(compareVersions)
      .at(-1)
    return active === undefined ? {} : { active }
  }

  function save(next: MemoryRecord): void {
    if (!writeRecord(root, MEMORY_KEY, JSON.stringify(next))) {
      throw new InstallError("No se pudo guardar el estado de la memoria en el disco.")
    }
    record = next
  }

  function newer(version: string | undefined): string | undefined {
    const { active } = record
    return active !== undefined && version !== undefined && compareVersions(version, active) > 0
      ? version
      : undefined
  }

  function refuseWhileBusy(): void {
    if (options.busy()) throw new InstallError(BUSY_MESSAGE)
  }

  function begin(
    task: MemoryTask,
    failure: string,
    work: (signal: AbortSignal) => Promise<void>,
  ): boolean {
    if (!supported || running !== undefined || closing.signal.aborted) return false
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, closing.signal])
    error = undefined
    percent = undefined
    const done = work(signal)
      .catch((cause: unknown) => {
        if (signal.aborted) return
        process.stderr.write(`aivora-backend: memory ${task} failed (${String(cause)})\n`)
        error = `${failure} ${installFailure(cause)}`
      })
      .finally(() => {
        running = undefined
        percent = undefined
      })
    running = { task, stop, done }
    return true
  }

  async function published(signal: AbortSignal, wanted?: string): Promise<EngramRelease> {
    try {
      return await officialRelease(
        target,
        {
          fetch: doFetch,
          signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
        },
        wanted,
      )
    } catch (cause) {
      if (cause instanceof InstallError) throw cause
      throw new InstallError("Revisa la conexión e inténtalo de nuevo.", { cause })
    }
  }

  async function download(release: EngramRelease, signal: AbortSignal): Promise<void> {
    percent = 0
    await installArtifacts({
      target: programOf(release.version),
      version: release.version,
      artifacts: [release.artifact],
      fetch: doFetch,
      redirectHosts: RELEASE_REDIRECT_HOSTS,
      extract,
      signal,
      onPercent: (value) => {
        percent = value
      },
    })
    percent = undefined
  }

  function look(): void {
    if (!supported || record.active !== undefined || closing.signal.aborted) return
    if (running !== undefined || looking !== undefined) return
    error = undefined
    looking = (options.find ?? findEngram)(home, closing.signal)
      .then((found) => {
        if (found === undefined || pinned === undefined) {
          own = undefined
          return
        }
        const { version } = found
        const usable = version !== undefined && compareVersions(version, pinned.version) >= 0
        own = { ...found, usable }
      })
      .catch((cause: unknown) => {
        process.stderr.write(`aivora-backend: search for engram failed (${String(cause)})\n`)
      })
      .finally(() => {
        looking = undefined
      })
  }

  async function copyOwn(source: string, version: string): Promise<void> {
    await rm(programOf(version), REMOVE)
    await mkdir(programOf(version), { recursive: true })
    await copyFile(source, binaryOf(version))
    await chmod(binaryOf(version), 0o755)
  }

  async function stopServer(): Promise<void> {
    const current = server
    server = undefined
    clients.abort()
    await Promise.allSettled(uses)
    clients = new AbortController()
    await current?.stop()
  }

  function use<T>(work: MemoryUse<T>): Promise<T> {
    if (server === undefined) return Promise.reject(new InstallError(UNAVAILABLE_MESSAGE))
    const pending = work(server.connection, clients.signal)
    uses.add(pending)
    const done = () => void uses.delete(pending)
    pending.then(done, done)
    return pending
  }

  function onStore(work: (version: string, signal: AbortSignal) => Promise<void>): Promise<void> {
    const { active } = record
    if (active === undefined) return Promise.reject(new InstallError(UNAVAILABLE_MESSAGE))
    if (running !== undefined) return Promise.reject(new InstallError(WORKING_MESSAGE))
    return use((_connection, signal) => work(active, signal))
  }

  function exportNotes(): Promise<void> {
    clearTimeout(exportTimer)
    const next = exporting.then(async () => {
      const { obsidianFolder } = record
      if (obsidianFolder === undefined) return
      try {
        if (!isFolder(obsidianFolder)) throw new InstallError(FOLDER_MESSAGE)
        await onStore((version, signal) =>
          engine.exportNotes(binaryOf(version), storeOf(version), obsidianFolder, signal),
        )
        obsidianError = undefined
      } catch (cause) {
        process.stderr.write(`aivora-backend: obsidian export failed (${String(cause)})\n`)
        obsidianError =
          cause instanceof InstallError ? `${EXPORT_MESSAGE} ${cause.message}` : EXPORT_MESSAGE
      }
    })
    exporting = next
    return next
  }

  function exportSoon(): void {
    clearTimeout(exportTimer)
    if (record.obsidianFolder === undefined || closing.signal.aborted) return
    exportTimer = setTimeout(() => {
      if (running === undefined) void exportNotes()
      else exportSoon()
    }, EXPORT_DELAY_MS)
    exportTimer.unref()
  }

  async function dropBackup(): Promise<void> {
    const { previous, ...kept } = record
    if (previous === undefined) return
    await rm(storeOf(previous), REMOVE)
    await rm(programOf(previous), REMOVE)
    save(kept)
  }

  async function purge(): Promise<string | undefined> {
    const remains: string[] = []
    const attempt = async (message: string, work: () => Promise<void>) => {
      await work().catch((cause: unknown) => {
        process.stderr.write(`aivora-backend: memory purge failed (${String(cause)})\n`)
        remains.push(message)
      })
    }
    await attempt(BACKUP_REMAINS, dropBackup)
    await attempt(FILE_REMAINS, () => onStore((version) => engine.compact(storeOf(version))))
    if (record.obsidianFolder !== undefined) {
      await exportNotes()
      if (obsidianError !== undefined) remains.push(NOTES_REMAIN)
    }
    return remains.length === 0 ? undefined : remains.join(" ")
  }

  async function serve(version: string, signal: AbortSignal): Promise<void> {
    const startedAt = now()
    let started: EngramServer | undefined
    started = await engine.serve(binaryOf(version), storeOf(version), signal, () => {
      if (started === undefined || server !== started) return
      server = undefined
      if (now() - startedAt < STEADY_MS || !resume()) error = SILENT_MESSAGE
    })
    server = started
    try {
      await started.check(version)
    } catch (cause) {
      await stopServer()
      throw cause
    }
    exportSoon()
  }

  async function verify(version: string, signal: AbortSignal): Promise<void> {
    await serve(version, signal)
    await engine.diagnose(binaryOf(version), storeOf(version), signal)
  }

  function resume(): boolean {
    const { active } = record
    if (active === undefined) return false
    return begin("start", "La memoria no arrancó. Pulsa «Reparar».", async (signal) => {
      await prune()
      await serve(active, signal)
    })
  }

  async function prune(): Promise<void> {
    const { active, previous } = record
    if (active === undefined) return
    for (const folder of [programs, stores]) {
      for (const version of versionsIn(folder)) {
        if (version !== active && version !== previous) {
          await rm(join(folder, version), REMOVE).catch(() => undefined)
        }
      }
    }
  }

  function schedule(from: number): void {
    clearTimeout(timer)
    if (closing.signal.aborted) return
    timer = setTimeout(() => void check(false), Math.max(0, from + CHECK_INTERVAL_MS - now()))
    timer.unref()
  }

  async function check(asked: boolean): Promise<void> {
    const { active } = record
    if (active === undefined || checking || closing.signal.aborted) return
    if (asked && running !== undefined) return
    checking = true
    if (asked) error = undefined
    try {
      if (asked && server !== undefined) {
        const answered = await server.check(active).then(
          () => true,
          () => false,
        )
        if (!answered) {
          error = SILENT_MESSAGE
          await stopServer()
        }
      }
      const { version } = await published(closing.signal)
      const { latest: _known, ...kept } = record
      const latest = newer(version)
      save({
        ...kept,
        checkedAt: new Date(now()).toISOString(),
        ...(latest === undefined ? {} : { latest }),
      })
    } catch {
      if (asked) {
        error ??= "No se pudo buscar una versión nueva. Revisa la conexión e inténtalo de nuevo."
      }
    } finally {
      checking = false
      schedule(now())
    }
  }

  async function install(release: EngramRelease, signal: AbortSignal): Promise<void> {
    const reused = own?.usable === true ? own : undefined
    const version = reused?.version ?? release.version
    const store = storeOf(version)
    const fresh = !existsSync(store)
    try {
      if (reused === undefined) await download(release, signal)
      else await copyOwn(reused.file, version)
      mkdirSync(store, { recursive: true, mode: 0o700 })
      await verify(version, signal)
      signal.throwIfAborted()
      save({ active: version })
      schedule(now() - CHECK_INTERVAL_MS)
    } catch (cause) {
      await stopServer()
      if (fresh) await rm(store, REMOVE).catch(() => undefined)
      if (reused === undefined) throw cause
      await rm(programOf(version), REMOVE).catch(() => undefined)
      if (signal.aborted) throw cause
      own = { ...reused, usable: false }
      throw new InstallError(
        `El Engram ${version} que ya tienes no sirvió y no se ha cambiado. ${installFailure(cause)}`,
        { cause },
      )
    }
  }

  async function update(from: string, signal: AbortSignal): Promise<void> {
    refuseWhileBusy()
    const release = await published(signal)
    const to = release.version
    if (newer(to) === undefined) {
      const { latest: _known, ...kept } = record
      save(kept)
      return
    }
    let stopped = false
    try {
      await download(release, signal)
      refuseWhileBusy()
      stopped = true
      await stopServer()
      await rm(storeOf(to), REMOVE)
      const real = realpathSync.native(stores)
      await engine.copyStore(binaryOf(to), join(real, from), join(real, to), signal)
      await verify(to, signal)
      signal.throwIfAborted()
      const { checkedAt, obsidianFolder } = record
      save({
        active: to,
        previous: from,
        ...(checkedAt === undefined ? {} : { checkedAt }),
        ...(obsidianFolder === undefined ? {} : { obsidianFolder }),
      })
    } catch (cause) {
      if (stopped) await stopServer()
      await rm(storeOf(to), REMOVE).catch(() => undefined)
      await rm(programOf(to), REMOVE).catch(() => undefined)
      if (stopped && !signal.aborted) {
        await serve(from, signal).catch((failure: unknown) => {
          process.stderr.write(`aivora-backend: engram ${from} did not return (${failure})\n`)
        })
      }
      throw cause
    }
    await prune()
  }

  async function repair(version: string, signal: AbortSignal): Promise<void> {
    refuseWhileBusy()
    await stopServer()
    try {
      await verify(version, signal)
      return
    } catch (cause) {
      signal.throwIfAborted()
      process.stderr.write(`aivora-backend: engram needs its files again (${String(cause)})\n`)
      await stopServer()
    }
    await download(pinned?.version === version ? pinned : await published(signal, version), signal)
    await verify(version, signal)
  }

  return {
    version: pinned?.version ?? "",
    status() {
      const { active, declined, checkedAt, obsidianFolder } = record
      const latest = newer(record.latest)
      const tooOld =
        own?.version !== undefined &&
        pinned !== undefined &&
        compareVersions(own.version, pinned.version) < 0
      const state = !supported
        ? "unsupported"
        : running !== undefined
          ? "working"
          : active !== undefined
            ? server === undefined
              ? "stopped"
              : "ready"
            : declined === true
              ? "declined"
              : "absent"
      return {
        state,
        checking: checking || looking !== undefined,
        downloadBytes: pinned?.artifact.bytes ?? 0,
        ...(running === undefined ? {} : { task: running.task }),
        ...(percent === undefined ? {} : { percent }),
        ...(active === undefined ? {} : { version: active }),
        ...(active !== undefined || own === undefined
          ? {}
          : {
              engram: {
                usable: own.usable,
                ...(own.version === undefined ? {} : { version: own.version }),
                ...(tooOld ? { required: pinned.version } : {}),
              },
            }),
        ...(latest === undefined ? {} : { latest }),
        ...(checkedAt === undefined ? {} : { checkedAt }),
        ...(error === undefined ? {} : { error }),
        ...(obsidianFolder === undefined ? {} : { obsidianFolder }),
        ...(obsidianFolder === undefined || obsidianError === undefined ? {} : { obsidianError }),
      }
    },
    connection: () => server?.connection,
    installed: () => record.active !== undefined,
    ready: async () => {
      if (running?.task === "start") await running.done
    },
    use,
    removeProject: (project) =>
      onStore((version, signal) =>
        engine.removeProject(binaryOf(version), storeOf(version), project, signal),
      ),
    purge,
    exportSoon,
    async setObsidianFolder(folder) {
      if (record.active === undefined) return UNAVAILABLE_MESSAGE
      if (folder !== undefined && !isFolder(folder)) return FOLDER_MESSAGE
      const { obsidianFolder: _known, ...kept } = record
      try {
        save({ ...kept, ...(folder === undefined ? {} : { obsidianFolder: folder }) })
      } catch (cause) {
        return installFailure(cause)
      }
      obsidianError = undefined
      await exportNotes()
      return undefined
    },
    start() {
      if (!supported) return
      if (record.active === undefined) {
        look()
        return
      }
      resume()
      const last = Date.parse(record.checkedAt ?? "")
      schedule(Number.isNaN(last) || last > now() ? 0 : last)
    },
    install() {
      if (pinned === undefined || record.active !== undefined || looking !== undefined) return false
      return begin("install", "No se pudo instalar la memoria.", (signal) =>
        install(pinned, signal),
      )
    },
    async decline() {
      if (running?.task === "install") {
        running.stop.abort()
        await running.done
      }
      if (!supported || record.active !== undefined) return
      error = undefined
      record = { declined: true }
      writeRecord(root, MEMORY_KEY, JSON.stringify(record))
    },
    look,
    check: () => void check(true),
    repair() {
      const { active } = record
      return (
        active !== undefined &&
        begin("repair", "No se pudo reparar la memoria.", (signal) => repair(active, signal))
      )
    },
    update() {
      const { active } = record
      return (
        active !== undefined &&
        begin("update", `No se pudo actualizar. Sigues con la versión ${active}.`, (signal) =>
          update(active, signal),
        )
      )
    },
    async close() {
      closing.abort()
      clearTimeout(timer)
      clearTimeout(exportTimer)
      await looking
      await running?.done
      await stopServer()
    },
  }
}
