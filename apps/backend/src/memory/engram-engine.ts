import { type ChildProcess, execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { promisify } from "node:util"
import { InstallError } from "../managed-install.ts"

const PROTOCOL = "engram-session-owned-v1"
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}$/
const COMMAND_TIMEOUT_MS = 60_000
const READY_TIMEOUT_MS = 30_000
const HEALTH_TIMEOUT_MS = 5_000
const STOP_TIMEOUT_MS = 6_000
const COMPACT_WAIT_MS = 2_000
const MAX_READINESS_LENGTH = 1024
const TAIL_LENGTH = 1000
const SYSTEM_VARIABLES = ["SystemRoot", "SystemDrive", "windir", "TEMP", "TMP", "TMPDIR"]

export interface MemoryConnection {
  readonly endpoint: string
  readonly token: string
}

export interface EngramServer {
  readonly connection: MemoryConnection
  check(version: string): Promise<void>
  stop(): Promise<void>
}

export interface EngramEngine {
  copyStore(binary: string, from: string, to: string, signal: AbortSignal): Promise<void>
  diagnose(binary: string, store: string, signal: AbortSignal): Promise<void>
  removeProject(binary: string, store: string, project: string, signal: AbortSignal): Promise<void>
  exportNotes(binary: string, store: string, folder: string, signal: AbortSignal): Promise<void>
  compact(store: string): Promise<void>
  serve(
    binary: string,
    store: string,
    signal: AbortSignal,
    onExit: () => void,
  ): Promise<EngramServer>
}

const run = promisify(execFile)

export function engramEnvironment(
  env: Record<string, string | undefined>,
  home: string,
  store: string,
): Record<string, string> {
  const system = SYSTEM_VARIABLES.flatMap((name) => {
    const value = env[name]
    return value === undefined ? [] : [[name, value] as const]
  })
  return {
    ...Object.fromEntries(system),
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    XDG_CONFIG_HOME: home,
    ENGRAM_DATA_DIR: store,
    ENGRAM_NO_UPDATE_CHECK: "1",
  }
}

function readiness(line: string, pid: number | undefined): string {
  let record: Record<string, unknown> = {}
  try {
    record = JSON.parse(line) as Record<string, unknown>
  } catch {}
  const { protocol, endpoint } = record
  if (
    protocol !== PROTOCOL ||
    typeof endpoint !== "string" ||
    !LOOPBACK.test(endpoint) ||
    record.pid !== pid
  ) {
    throw new InstallError("Engram respondió de una forma que Aivora no reconoce.")
  }
  return endpoint
}

function firstLine(child: ChildProcess, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ""
    const limit = AbortSignal.any([signal, AbortSignal.timeout(READY_TIMEOUT_MS)])
    const fail = () => reject(new InstallError("Engram no arrancó."))
    if (limit.aborted) fail()
    limit.addEventListener("abort", fail, { once: true })
    child.once("error", fail)
    child.once("close", fail)
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      if (text.includes("\n")) return
      text += chunk
      const end = text.indexOf("\n")
      if (end !== -1) resolve(text.slice(0, end))
      else if (text.length > MAX_READINESS_LENGTH) fail()
    })
  })
}

export function createEngramEngine(
  home: string,
  env: Record<string, string | undefined> = process.env,
): EngramEngine {
  async function command(
    binary: string,
    store: string,
    args: readonly string[],
    signal: AbortSignal,
  ): Promise<string> {
    const { stdout } = await run(binary, [...args], {
      cwd: home,
      env: engramEnvironment(env, home, store),
      timeout: COMMAND_TIMEOUT_MS,
      signal,
      windowsHide: true,
    })
    return stdout
  }

  async function answer(
    binary: string,
    store: string,
    args: readonly string[],
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    try {
      return JSON.parse(await command(binary, store, args, signal)) as Record<string, unknown>
    } catch (cause) {
      if (!signal.aborted) process.stderr.write(`aivora-backend: ${String(cause)}\n`)
      throw new InstallError("Engram no pudo terminar la comprobación.", { cause })
    }
  }

  return {
    async copyStore(binary, from, to, signal) {
      const args = ["--data-dir", from, "--output-dir", to, "--confirm-quiescent", "--json"]
      const result = await answer(binary, to, ["migrate-copy", ...args], signal)
      if (result.migration_completed !== true) {
        throw new InstallError("No se pudo copiar la memoria guardada.")
      }
    },
    async diagnose(binary, store, signal) {
      const { status } = await answer(binary, store, ["doctor", "--json"], signal)
      if (status !== "ok" && status !== "warning") {
        throw new InstallError("Engram encontró un problema en la memoria guardada.")
      }
    },
    async removeProject(binary, store, project, signal) {
      await command(binary, store, ["delete", "project", project, "--hard"], signal)
    },
    async exportNotes(binary, store, folder, signal) {
      const args = ["--vault", folder, "--all", "--graph-config", "skip"]
      await command(binary, store, ["obsidian-export", ...args], signal)
    },
    async compact(store) {
      const { DatabaseSync } = await import("node:sqlite")
      const database = new DatabaseSync(join(store, "engram.db"), { timeout: COMPACT_WAIT_MS })
      try {
        const indexes = database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE '%USING fts5%'",
          )
          .all()
        for (const { name } of indexes) {
          database.exec(`INSERT INTO "${name}"("${name}") VALUES('optimize')`)
        }
        database.exec("VACUUM")
        const flushed = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()
        if (flushed?.busy !== 0) throw new InstallError("La memoria está en uso.")
      } finally {
        database.close()
      }
    },
    async serve(binary, store, signal, onExit) {
      const token = randomBytes(32).toString("hex")
      const child = spawn(binary, ["serve", "--session-owned"], {
        cwd: home,
        env: { ...engramEnvironment(env, home, store), ENGRAM_TOKEN: token },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      })
      let tail = ""
      let stopping = false
      const closed = new Promise<void>((resolve) => {
        child.once("close", () => resolve())
        child.once("error", () => resolve())
      })
      child.stdin.on("error", () => undefined)
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => {
        tail = (tail + chunk).slice(-TAIL_LENGTH)
      })

      async function stop(): Promise<void> {
        stopping = true
        child.stdin.end()
        const kill = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS)
        await closed
        clearTimeout(kill)
      }

      try {
        const endpoint = readiness(await firstLine(child, signal), child.pid)
        const read = async (path: string) => {
          const response = await fetch(`${endpoint}${path}`, {
            headers: { authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
          })
          return response.ok ? ((await response.json()) as Record<string, unknown> | null) : null
        }
        void closed.then(() => {
          if (stopping) return
          process.stderr.write(`aivora-backend: engram stopped (${tail.trim()})\n`)
          onExit()
        })
        return {
          connection: { endpoint, token },
          async check(version) {
            const health = await read("/health")
            if (health?.status !== "ok" || health.version !== version) {
              throw new InstallError("Engram no respondió bien a la comprobación.")
            }
            const store = await read("/compatibility")
            if (store?.status !== "ready" || store.active_reuse_authorized !== true) {
              throw new InstallError("Esta versión de Engram no puede abrir la memoria guardada.")
            }
          },
          stop,
        }
      } catch (error) {
        await stop()
        if (!signal.aborted) {
          process.stderr.write(`aivora-backend: engram did not start (${tail.trim()})\n`)
        }
        throw error
      }
    },
  }
}
