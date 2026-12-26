import { type ChildProcess, type StdioOptions, spawn } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { delimiter, isAbsolute, join } from "node:path"
import { ALLOWED_ORIGINS_ENV, BACKEND_TOKEN_ENV } from "../env.ts"

export const VERSION_PROBE_TIMEOUT_MS = 4_000

const LAUNCH_ONLY_VARIABLES: ReadonlySet<string> = new Set([
  "ELECTRON_RUN_AS_NODE",
  BACKEND_TOKEN_ENV,
  ALLOWED_ORIGINS_ENV,
  "CLAUDECODE",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
])

export type VersionProbeResult =
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly timedOut: boolean }
  | { readonly kind: "ok"; readonly version: string | null }

export interface VersionProbeOptions {
  readonly timeoutMs?: number
  readonly env?: Record<string, string | undefined>
  readonly platform?: NodeJS.Platform
}

export function cliEnvironment(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !LAUNCH_ONLY_VARIABLES.has(name.toUpperCase())),
  )
}

function isRunnableFile(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (platform !== "win32") accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function pathValue(env: Record<string, string | undefined>): string {
  return env.PATH ?? env.Path ?? env.path ?? ""
}

export function resolveBinary(
  command: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const extensions =
    platform === "win32"
      ? [...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((ext) => ext.length > 0), ""]
      : [""]
  const candidatesOf = (base: string): string[] =>
    extensions.flatMap((ext) => (ext === "" ? [base] : [base + ext.toLowerCase(), base + ext]))

  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    return candidatesOf(command).find((candidate) => isRunnableFile(candidate, platform))
  }
  for (const dir of pathValue(env).split(delimiter)) {
    if (dir.length === 0) continue
    const found = candidatesOf(join(dir, command)).find((candidate) =>
      isRunnableFile(candidate, platform),
    )
    if (found !== undefined) return found
  }
  return undefined
}

export function parseVersion(output: string): string | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(output)
  return match === null ? null : `${match[1]}.${match[2]}.${match[3]}`
}

type Triple = readonly [number, number, number]

function toTriple(version: string): Triple | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim())
  if (match === null) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareVersions(a: string, b: string): number {
  const left = toTriple(a)
  const right = toTriple(b)
  if (left === undefined || right === undefined) throw new Error(`not a version: ${a} / ${b}`)
  for (let index = 0; index < 3; index += 1) {
    const delta = (left[index] as number) - (right[index] as number)
    if (delta !== 0) return delta
  }
  return 0
}

export function satisfiesRange(version: string, range: string): boolean {
  return range
    .trim()
    .split(/\s+/)
    .every((comparator) => {
      const match = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(comparator)
      if (match === null) throw new Error(`unsupported version range: ${range}`)
      const delta = compareVersions(version, match[2] as string)
      switch (match[1]) {
        case ">=":
          return delta >= 0
        case "<=":
          return delta <= 0
        case ">":
          return delta > 0
        case "<":
          return delta < 0
        default:
          return delta === 0
      }
    })
}

export function launchCli(
  binary: string,
  args: readonly string[],
  env: Record<string, string | undefined>,
  stdio: StdioOptions = "pipe",
): ChildProcess {
  const options = { env: cliEnvironment(env), stdio, windowsHide: true }
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(binary)
    ? spawn(`"${binary}" ${args.join(" ")}`, { ...options, shell: true })
    : spawn(binary, [...args], options)
}

export function killTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  if (platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
    killer.on("error", () => child.kill())
    return
  }
  child.kill("SIGKILL")
}

export function probeVersion(
  command: string,
  options: VersionProbeOptions = {},
): Promise<VersionProbeResult> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const timeoutMs = options.timeoutMs ?? VERSION_PROBE_TIMEOUT_MS
  const binary = resolveBinary(command, env, platform)
  if (binary === undefined) return Promise.resolve({ kind: "missing" })

  return new Promise<VersionProbeResult>((resolve) => {
    let settled = false
    let output = ""
    const viaShell = platform === "win32" && /\.(cmd|bat)$/i.test(binary)
    let child: ChildProcess
    try {
      child = viaShell
        ? spawn(`"${binary}" --version`, {
            shell: true,
            env: cliEnvironment(env),
            windowsHide: true,
          })
        : spawn(binary, ["--version"], { env: cliEnvironment(env), windowsHide: true })
    } catch {
      resolve({ kind: "failed", timedOut: false })
      return
    }

    const settle = (result: VersionProbeResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const timer = setTimeout(() => {
      killTree(child, platform)
      settle({ kind: "failed", timedOut: true })
    }, timeoutMs)

    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      output += chunk
    })
    child.stderr?.resume()
    child.on("error", () => settle({ kind: "failed", timedOut: false }))
    child.on("close", (code) => {
      if (code !== 0) {
        settle({ kind: "failed", timedOut: false })
        return
      }
      settle({ kind: "ok", version: parseVersion(output) })
    })
  })
}
