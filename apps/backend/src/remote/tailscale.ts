import { execFile } from "node:child_process"
import { dirname, join } from "node:path"
import type { RemoteTailscale } from "@aivora/contracts"
import { isRecord } from "../stored-file.ts"

const STATUS_TIMEOUT_MS = 5_000
const SERVE_TIMEOUT_MS = 15_000
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024
const HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/

export type CommandResult =
  | { readonly kind: "done"; readonly code: number; readonly stdout: string }
  | { readonly kind: "missing" }
  | { readonly kind: "failed" }

export type RunTailscale = (args: readonly string[], timeoutMs: number) => Promise<CommandResult>

export interface TailscaleState {
  readonly state: RemoteTailscale
  readonly host?: string
}

export type ServeUse =
  | { readonly kind: "free" }
  | { readonly kind: "root"; readonly proxy: string }
  | { readonly kind: "other" }

export interface Tailscale {
  status(): Promise<TailscaleState>
  serving(port: number): Promise<ServeUse | undefined>
  publish(port: number, proxy: string): Promise<boolean>
  unpublish(port: number): Promise<boolean>
}

function programs(): readonly string[] {
  if (process.platform === "win32") {
    return [
      join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe"),
      "tailscale.exe",
    ]
  }
  return process.platform === "darwin"
    ? ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
    : ["tailscale"]
}

function runProgram(
  program: string,
  args: readonly string[],
  timeout: number,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      program,
      [...args],
      {
        cwd: dirname(process.execPath),
        timeout,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error === null) resolve({ kind: "done", code: 0, stdout })
        else if (error.code === "ENOENT") resolve({ kind: "missing" })
        else if (typeof error.code === "number") {
          resolve({ kind: "done", code: error.code, stdout })
        } else resolve({ kind: "failed" })
      },
    )
  })
}

export const runTailscale: RunTailscale = async (args, timeoutMs) => {
  for (const program of programs()) {
    const result = await runProgram(program, args, timeoutMs).catch(
      (): CommandResult => ({ kind: "failed" }),
    )
    if (result.kind !== "missing") return result
  }
  return { kind: "missing" }
}

function parsed(result: CommandResult): unknown {
  if (result.kind !== "done" || result.code !== 0) return undefined
  try {
    return JSON.parse(result.stdout)
  } catch {
    return undefined
  }
}

function field(value: unknown, key: string): Record<string, unknown> {
  const inner = isRecord(value) ? value[key] : undefined
  return isRecord(inner) ? inner : {}
}

const portOf = (hostPort: string): number => Number(hostPort.slice(hostPort.lastIndexOf(":") + 1))

function serveUse(status: unknown, port: number): ServeUse {
  const foreground = Object.values(field(status, "Foreground"))
  const claimed = (config: unknown): boolean =>
    Object.hasOwn(field(config, "TCP"), String(port)) ||
    Object.keys(field(config, "Web")).some((site) => portOf(site) === port)
  if (foreground.some(claimed)) return { kind: "other" }
  const funnels = Object.entries(field(status, "AllowFunnel"))
  if (funnels.some(([site, allowed]) => allowed === true && portOf(site) === port)) {
    return { kind: "other" }
  }
  const sites = Object.entries(field(status, "Web")).filter(([site]) => portOf(site) === port)
  if (sites.length === 0) return claimed(status) ? { kind: "other" } : { kind: "free" }
  const [site] = sites
  if (sites.length > 1 || site === undefined) return { kind: "other" }
  const root = field(site[1], "Handlers")["/"]
  return isRecord(root) && typeof root.Proxy === "string"
    ? { kind: "root", proxy: root.Proxy }
    : { kind: "other" }
}

function tailscaleState(result: CommandResult): TailscaleState {
  if (result.kind === "missing") return { state: "missing" }
  if (result.kind === "failed") return { state: "failed" }
  if (result.code !== 0) return { state: "stopped" }
  const status = parsed(result)
  if (!isRecord(status)) return { state: "failed" }
  if (status.BackendState === "NeedsLogin" || status.BackendState === "NeedsMachineAuth") {
    return { state: "signed_out" }
  }
  if (status.BackendState !== "Running") return { state: "stopped" }
  const self = field(status, "Self")
  if (isRecord(self.CapMap) && !Object.hasOwn(self.CapMap, "https")) return { state: "no_https" }
  const host = typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "").toLowerCase() : ""
  return HOST_PATTERN.test(host) ? { state: "ready", host } : { state: "no_https" }
}

export function createTailscale(run: RunTailscale = runTailscale): Tailscale {
  const succeeded = async (args: readonly string[]): Promise<boolean> => {
    const result = await run(args, SERVE_TIMEOUT_MS)
    return result.kind === "done" && result.code === 0
  }
  return {
    status: async () =>
      tailscaleState(await run(["status", "--json", "--peers=false"], STATUS_TIMEOUT_MS)),
    async serving(port) {
      const status = parsed(await run(["serve", "status", "--json"], SERVE_TIMEOUT_MS))
      return status === undefined ? undefined : serveUse(status, port)
    },
    publish: (port, proxy) => succeeded(["serve", "--bg", `--https=${port}`, proxy]),
    unpublish: (port) => succeeded(["serve", `--https=${port}`, "--set-path=/", "off"]),
  }
}
