import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { constants, setPriority } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { stripVTControlCharacters } from "node:util"
import type { VideoJobStage } from "@aivora/contracts"
import { AgentToolError, type Fields, isFields } from "../agent-tools/agent-tool.ts"
import { killTree } from "../providers/probe-cli.ts"
import { groupMegabytes, IN_GROUP, killGroup } from "./process-group.ts"
import type { VideoTools } from "./video-suite.ts"

export const VIDEO_TIMEOUT_MS = 15 * 60 * 1000
export const CHECK_TIMEOUT_MS = 3 * 60 * 1000
export const RENDER_WORKERS = 2
export const MEMORY_LIMIT_MB = 4096
const MEMORY_PAUSE_MS = 250
const OUTPUT_LENGTH = 4 * 1024 * 1024
const REASON_LINES = 6
const REASON_LENGTH = 600
const FINDINGS = 6
const PROGRESS = "@hf-progress "

const PASSED_VARIABLES = [
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATH",
  "PATHEXT",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "ProgramFiles",
]

const MEMORY_JOB = `$ErrorActionPreference = "Stop"
Add-Type -Namespace Aivora -Name Job -MemberDefinition @"
[DllImport("kernel32.dll")] public static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
[DllImport("kernel32.dll")] public static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] data, int length);
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int access, bool inherit, int id);
[DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
"@
$limits = New-Object byte[] 144
[BitConverter]::GetBytes(0x200).CopyTo($limits, 16)
[BitConverter]::GetBytes([long]MEGABYTES * 1MB).CopyTo($limits, 120)
$job = [Aivora.Job]::CreateJobObject([IntPtr]::Zero, [IntPtr]::Zero)
if (-not [Aivora.Job]::SetInformationJobObject($job, 9, $limits, 144)) { exit 1 }
$process = [Aivora.Job]::OpenProcess(0x101, $false, PROCESS)
if (-not [Aivora.Job]::AssignProcessToJobObject($job, $process)) { exit 1 }`

export const OFFLINE_GUARD = `"use strict"
const net = require("node:net")
const childProcess = require("node:child_process")
const dns = require("node:dns")
const { syncBuiltinESMExports } = require("node:module")
const mark = Symbol.for("aivora.offline")
if (!globalThis[mark]) {
  globalThis[mark] = true
  const megabytes = process.env.AIVORA_MEMORY_LIMIT_MB
  delete process.env.AIVORA_MEMORY_LIMIT_MB
  if (megabytes !== undefined) {
    const script = ${JSON.stringify(MEMORY_JOB)}
      .replace("MEGABYTES", megabytes)
      .replace("PROCESS", process.pid)
    const shell = process.env.SystemRoot + "\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe"
    const encoded = Buffer.from(script, "utf16le").toString("base64")
    const { status } = childProcess.spawnSync(
      shell,
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { stdio: "ignore", windowsHide: true, timeout: 60000 },
    )
    if (status !== 0) {
      process.stderr.write("Windows no permitió limitar la memoria del vídeo con JavaScript.")
      process.exit(1)
    }
  }
  const leader = process.env.AIVORA_GROUP_LEADER
  delete process.env.AIVORA_GROUP_LEADER
  if (leader !== undefined) {
    const parent = process.ppid
    setInterval(() => {
      if (process.ppid !== parent) process.kill(-process.pid, "SIGKILL")
    }, 1000).unref()
  }
  const local = new Set(["127.0.0.1", "::1", "localhost"])
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    const target =
      typeof first === "object" && first !== null
        ? first
        : typeof first === "number" || /^\\d+$/.test(first)
          ? { host: typeof args[1] === "string" ? args[1] : undefined }
          : { path: first }
    if (target.path == null && !local.has(target.host ?? "localhost")) {
      process.nextTick(() => this.destroy(new Error("Aivora blocks the network while rendering")))
      return this
    }
    return connect.apply(this, args)
  }
  for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (!/^(lookup|resolve|reverse)/.test(name)) continue
      const ask = target[name]
      target[name] = function (host, ...rest) {
        if (!local.has(host)) throw new Error("Aivora blocks the network while rendering")
        return ask.call(this, host, ...rest)
      }
    }
  }
  const start = childProcess.ChildProcess.prototype.spawn
  childProcess.ChildProcess.prototype.spawn = function (options) {
    if (process.platform !== "win32") options.detached = false
    if (options.file === process.execPath) {
      const [name, ...rest] = options.args
      return start.call(this, { ...options, args: [name, "--require", __filename, ...rest] })
    }
    if (!/chrome-headless-shell(\\.exe)?$/i.test(options.file)) return start.call(this, options)
    const [name, ...given] = options.args
    if (given.some((arg) => /^--(no-sandbox|single-process|disable-web-security|remote-debugging-port)/.test(arg))) {
      throw new Error("Aivora only opens the browser with its sandbox")
    }
    const args = [
      name,
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      "--proxy-bypass-list=<-loopback>",
      "--proxy-server=http://blocked.invalid:1",
      "--block-new-web-contents",
      ...given.filter((arg) => !arg.startsWith("--proxy-server")),
    ]
    return start.call(this, { ...options, args })
  }
  syncBuiltinESMExports()
}
`

export interface RenderRequest {
  readonly job: string
  readonly project: string
  readonly tools: VideoTools
  readonly scripted: boolean
}

export type RenderVideo = (
  request: RenderRequest,
  signal: AbortSignal,
  onProgress: (stage: VideoJobStage, percent: number) => void,
) => Promise<string>

interface Finished {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

function closed(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("close", resolve)
  })
}

export function renderEnvironment(
  { job, tools, scripted }: RenderRequest,
  guard: string,
  source: Record<string, string | undefined> = process.env,
  grouped: boolean = IN_GROUP,
): Record<string, string> {
  const wanted = new Set(PASSED_VARIABLES.map((name) => name.toUpperCase()))
  const passed = Object.entries(source).filter(
    (entry): entry is [string, string] =>
      wanted.has(entry[0].toUpperCase()) && entry[1] !== undefined,
  )
  const folder = (name: string): string => {
    const path = join(job, name)
    mkdirSync(path, { recursive: true })
    return path
  }
  const home = folder("home")
  const cache = folder("cache")
  const temporary = folder("temp")
  return {
    ...Object.fromEntries(passed),
    ELECTRON_RUN_AS_NODE: "1",
    NODE_OPTIONS: `--require "${guard.replaceAll("\\", "/")}"`,
    HOME: home,
    USERPROFILE: home,
    APPDATA: folder("appdata"),
    LOCALAPPDATA: folder("localappdata"),
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
    HYPERFRAMES_CONFIG_DIR: folder("config"),
    HYPERFRAMES_CACHE_DIR: cache,
    HYPERFRAMES_FONT_CACHE_DIR: join(cache, "fonts"),
    HYPERFRAMES_EXTRACT_CACHE_DIR: join(cache, "frames"),
    HYPERFRAMES_BROWSER_PATH: tools.browser,
    PRODUCER_HEADLESS_SHELL_PATH: tools.browser,
    HYPERFRAMES_FFMPEG_PATH: tools.ffmpeg,
    HYPERFRAMES_FFPROBE_PATH: tools.ffprobe,
    ...(grouped ? { AIVORA_GROUP_LEADER: "1" } : {}),
    ...(scripted && !grouped ? { AIVORA_MEMORY_LIMIT_MB: String(MEMORY_LIMIT_MB) } : {}),
    HYPERFRAMES_CHROME_SANDBOX: "1",
    PRODUCER_RESTRICT_PAGE_NETWORK: "true",
    HYPERFRAMES_NO_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    HYPERFRAMES_NO_UPDATE_CHECK: "1",
    HYPERFRAMES_NO_AUTO_INSTALL: "1",
    HYPERFRAMES_NO_OPTIONAL_INSTALL: "1",
    HYPERFRAMES_NO_PREVIEW_DISCOVERY: "1",
    HYPERFRAMES_NO_WARM_CHECK: "1",
    HYPERFRAMES_SKIP_SKILLS: "1",
  }
}

export function checkFindings(stdout: string): readonly string[] | undefined {
  let report: unknown
  try {
    report = JSON.parse(stdout.slice(stdout.indexOf("{")))
  } catch {
    return undefined
  }
  if (!isFields(report)) return undefined
  if (report.ok === true) return []
  const errors = Object.values(report)
    .filter(isFields)
    .flatMap(({ findings }) => (Array.isArray(findings) ? findings.filter(isFields) : []))
    .filter(({ severity }) => severity === "error")
  if (errors.length === 0) {
    const { error } = report
    return isFields(error) && typeof error.message === "string" ? [error.message] : undefined
  }
  return errors
    .slice(0, FINDINGS)
    .map(({ code, selector, message, fixHint }: Fields) =>
      [code, selector, message, fixHint].filter((part) => typeof part === "string").join(" · "),
    )
}

export function progressOf(line: string): number | undefined {
  if (!line.startsWith(PROGRESS)) return undefined
  try {
    const { pct } = JSON.parse(line.slice(PROGRESS.length)) as { pct?: unknown }
    return typeof pct === "number" && pct >= 0 && pct <= 100 ? Math.round(pct) : undefined
  } catch {
    return undefined
  }
}

function reasonOf({ stdout, stderr }: Finished, job: string): string {
  const lines = stripVTControlCharacters(stderr.trim() === "" ? stdout : stderr)
    .replaceAll(job, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(PROGRESS))
  return lines.slice(-REASON_LINES).join(" ").slice(-REASON_LENGTH)
}

function failed(message: string, reason: string): AgentToolError {
  return new AgentToolError(
    "render_failed",
    reason === "" ? message : `${message} Motivo: ${reason}`,
  )
}

export function createHyperframesRenderer(
  timeoutMs: number = VIDEO_TIMEOUT_MS,
  checkTimeoutMs: number = CHECK_TIMEOUT_MS,
): RenderVideo {
  return async (request, cancelled, onProgress) => {
    cancelled.throwIfAborted()
    const { job, project, tools } = request
    const limit = AbortSignal.any([cancelled, AbortSignal.timeout(timeoutMs)])
    let signal = request.scripted
      ? AbortSignal.any([limit, AbortSignal.timeout(checkTimeoutMs)])
      : limit
    const guard = join(job, "offline.cjs")
    writeFileSync(guard, OFFLINE_GUARD)
    const env = renderEnvironment(request, guard)
    const output = join(job, "video.mp4")

    async function run(
      args: readonly string[],
      onLine: (line: string) => void = () => undefined,
    ): Promise<Finished> {
      signal.throwIfAborted()
      const child = spawn(process.execPath, ["--require", guard, tools.cli, ...args], {
        cwd: project,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: IN_GROUP,
      })
      const ended = closed(child)
      ended.catch(() => undefined)
      try {
        if (child.pid !== undefined) {
          setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
        }
      } catch {}
      let stdout = ""
      let stderr = ""
      let line = ""
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        stdout = (stdout + chunk).slice(-OUTPUT_LENGTH)
        const lines = (line + chunk).split("\n")
        line = lines.pop() ?? ""
        for (const complete of lines) onLine(complete)
      })
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-OUTPUT_LENGTH)
      })
      const stop = () => (IN_GROUP ? killGroup(child) : killTree(child))
      const finished = new AbortController()
      child.once("exit", () => {
        finished.abort()
        if (IN_GROUP) stop()
      })
      let excess: string | undefined
      const watch = async (group: number) => {
        let unread = 0
        while (!finished.signal.aborted) {
          const used = await groupMegabytes(group, finished.signal)
          if (finished.signal.aborted) return
          unread = used === undefined ? unread + 1 : 0
          if (unread > 1) excess = "macOS no permitió medir la memoria del vídeo con JavaScript."
          if (used !== undefined && used > MEMORY_LIMIT_MB) {
            excess = `El vídeo con JavaScript usó más de ${MEMORY_LIMIT_MB / 1024} GB de memoria y se detuvo. Simplifícalo y vuelve a intentarlo.`
          }
          if (excess !== undefined) return stop()
          await sleep(MEMORY_PAUSE_MS, undefined, { signal: finished.signal }).catch(
            () => undefined,
          )
        }
      }
      signal.addEventListener("abort", stop, { once: true })
      if (IN_GROUP && request.scripted && child.pid !== undefined) void watch(child.pid)
      try {
        const code = await ended
        signal.throwIfAborted()
        if (excess !== undefined) throw new AgentToolError("render_failed", excess)
        return { code, stdout, stderr }
      } finally {
        finished.abort()
        signal.removeEventListener("abort", stop)
      }
    }

    try {
      onProgress("checking", 0)
      const check = await run([
        "check",
        project,
        "--json",
        "--no-contrast",
        "--no-craft",
        "--no-browser-gpu",
      ])
      const findings = checkFindings(check.stdout)
      if (findings === undefined) {
        throw failed("No se pudo comprobar el vídeo.", reasonOf(check, job))
      }
      if (findings.length > 0 || check.code !== 0) {
        throw new AgentToolError(
          "check_failed",
          `El vídeo no pasó la comprobación. Corrige esto y vuelve a intentarlo: ${findings.join(" | ")}`,
        )
      }
      signal = limit
      onProgress("rendering", 0)
      const render = await run(
        [
          "render",
          project,
          "--output",
          output,
          "--format",
          "mp4",
          "--fps",
          "30",
          "--workers",
          String(RENDER_WORKERS),
          "--no-browser-gpu",
          "--no-best-effort",
          "--refuse-outside-files",
        ],
        (line) => {
          const percent = progressOf(line)
          if (percent !== undefined) onProgress("rendering", percent)
        },
      )
      if (render.code !== 0) throw failed("No se pudo crear el vídeo.", reasonOf(render, job))
      return output
    } catch (error) {
      cancelled.throwIfAborted()
      if (signal.aborted) {
        throw new AgentToolError(
          "timed_out",
          "El vídeo tardó demasiado y se detuvo. Prueba con uno más corto o con menos elementos y, si lleva JavaScript, revisa que ningún bucle se quede sin terminar.",
        )
      }
      throw error instanceof AgentToolError
        ? error
        : failed(
            "No se pudieron abrir las herramientas de vídeo.",
            error instanceof Error ? error.message : "",
          )
    }
  }
}
