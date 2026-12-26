import type { ChildProcess } from "node:child_process"
import type { Readable, Writable } from "node:stream"
import backendPackage from "../../../package.json" with { type: "json" }
import { killTree, launchCli, parseVersion, resolveBinary } from "../probe-cli.ts"
import {
  JsonRpcStdioClient,
  type NotificationHandler,
  type ServerRequestHandler,
} from "./jsonrpc-stdio.ts"

export type CodexEnv = Record<string, string | undefined>

export const CODEX_PATH_VARIABLE = "AIVORA_CODEX_PATH"
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
export const EXIT_WAIT_MS = 5_000

const BACKEND_VERSION =
  typeof backendPackage.version === "string" && backendPackage.version !== ""
    ? backendPackage.version
    : "0.0.0"

export function launchCodex(
  args: readonly string[],
  env: CodexEnv,
  binaryPath?: string,
): ChildProcess {
  const command = binaryPath ?? env[CODEX_PATH_VARIABLE] ?? "codex"
  const binary = resolveBinary(command, env)
  if (binary === undefined) throw new Error("Codex CLI (`codex`) was not found.")
  return launchCli(binary, args, env)
}

export interface CodexConnectionOptions {
  readonly env: CodexEnv
  readonly binaryPath?: string
  readonly launchArgs?: readonly string[]
  readonly onNotification?: NotificationHandler
  readonly onRequest?: ServerRequestHandler
  readonly onClose?: (reason: string) => void
}

export interface CodexConnection {
  readonly client: JsonRpcStdioClient
  readonly exited: Promise<void>
  kill(): void
}

export function connectCodex(options: CodexConnectionOptions): CodexConnection {
  const child = launchCodex(
    ["app-server", ...(options.launchArgs ?? [])],
    options.env,
    options.binaryPath,
  )
  child.stderr?.resume()
  const client = new JsonRpcStdioClient({
    input: child.stdout as Readable,
    output: child.stdin as Writable,
    ...(options.onNotification === undefined ? {} : { onNotification: options.onNotification }),
    ...(options.onRequest === undefined ? {} : { onRequest: options.onRequest }),
    ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
  })
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve())
    child.once("error", () => resolve())
  })
  child.once("error", (error) => client.close(error.message))
  child.once("close", (code) => client.close(`codex app-server exited with code ${code}`))
  return { client, exited, kill: () => killTree(child) }
}

export function waitForExit(connection: CodexConnection, timeoutMs = EXIT_WAIT_MS): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    timer.unref?.()
    void connection.exited.then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export interface HandshakeDetails {
  readonly version: string | null
  readonly codexHome?: string
}

export async function handshakeDetails(
  client: JsonRpcStdioClient,
  timeoutMs: number,
): Promise<HandshakeDetails> {
  const result = await client.request<{ userAgent?: unknown; codexHome?: unknown }>(
    "initialize",
    {
      clientInfo: { name: "aivora", title: "Aivora", version: BACKEND_VERSION },
      capabilities: { experimentalApi: true },
    },
    timeoutMs,
  )
  client.notify("initialized")
  const agent = typeof result?.userAgent === "string" ? result.userAgent : ""
  const codexHome =
    typeof result?.codexHome === "string" && result.codexHome !== "" ? result.codexHome : undefined
  return {
    version: parseVersion(agent),
    ...(codexHome === undefined ? {} : { codexHome }),
  }
}

export async function handshake(
  client: JsonRpcStdioClient,
  timeoutMs: number,
): Promise<string | null> {
  return (await handshakeDetails(client, timeoutMs)).version
}
