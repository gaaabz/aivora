import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"

const INSTALL_MARK = "suite.json"
const RENAME_ATTEMPTS = 10
const RETRY_MS = 200
const MAX_REDIRECTS = 5

export const REMOVE = {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: RETRY_MS,
} as const

export interface Artifact {
  readonly path: string
  readonly url: string
  readonly sha256: string
  readonly bytes: number
  readonly file?: string
}

export type Extract = (archive: string, into: string, signal: AbortSignal) => Promise<void>

export interface ManagedInstall {
  readonly target: string
  readonly version: string
  readonly artifacts: readonly Artifact[]
  readonly fetch: typeof fetch
  readonly redirectHosts?: readonly string[]
  readonly extract: Extract
  readonly signal: AbortSignal
  readonly onPercent: (percent: number) => void
}

export class InstallError extends Error {}

const run = promisify(execFile)

export function extractWithTar(
  env: Record<string, string | undefined>,
  options: readonly string[] = [],
): Extract {
  const tar =
    process.platform === "win32"
      ? join(env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : process.platform === "darwin"
        ? "/usr/bin/tar"
        : "tar"
  return async (archive, into, signal) => {
    await run(tar, ["-xf", archive, "-C", into, ...options], { signal, windowsHide: true })
  }
}

export function isInstalled(target: string): boolean {
  return existsSync(join(target, INSTALL_MARK))
}

export function installFailure(error: unknown): string {
  return error instanceof InstallError
    ? error.message
    : `No se pudo instalar en el disco. Motivo: ${error instanceof Error ? error.message : String(error)}`
}

function isTrusted(host: string, hosts: readonly string[]): boolean {
  return hosts.some((known) => (known.startsWith(".") ? host.endsWith(known) : host === known))
}

export async function fetchOfficial(
  url: string,
  {
    fetch: doFetch,
    signal,
    redirectHosts = [],
  }: Pick<ManagedInstall, "fetch" | "signal" | "redirectHosts">,
): Promise<Response> {
  let next = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await doFetch(next, { signal, redirect: "manual" })
    if (response.ok) return response
    await response.body?.cancel()
    const location = response.headers.get("location")
    if (location === null) break
    const target = new URL(location, next)
    if (target.protocol !== "https:" || !isTrusted(target.host, redirectHosts)) break
    next = target.href
  }
  throw new Error("the official source did not answer")
}

async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}

async function download(
  artifact: Artifact,
  file: string,
  install: ManagedInstall,
  onBytes: (count: number) => void,
): Promise<void> {
  const { signal } = install
  const mismatch = () =>
    new InstallError(
      `El archivo descargado de ${artifact.url} no coincide con la versión verificada. No se instaló nada.`,
    )
  const unreachable = () =>
    new InstallError(
      `No se pudo descargar ${artifact.url}. Revisa la conexión e inténtalo de nuevo.`,
    )
  const response = await fetchOfficial(artifact.url, install).catch(() => undefined)
  const body = response?.body ?? null
  if (body === null) throw unreachable()
  const hash = createHash("sha256")
  let received = 0
  async function* arriving(): AsyncGenerator<Uint8Array> {
    try {
      yield* Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
    } catch {
      throw unreachable()
    }
  }
  await pipeline(
    arriving,
    async function* (source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        received += chunk.length
        if (received > artifact.bytes) throw mismatch()
        hash.update(chunk)
        onBytes(chunk.length)
        yield chunk
      }
    },
    createWriteStream(file),
    { signal },
  )
  if (received !== artifact.bytes || hash.digest("hex") !== artifact.sha256) throw mismatch()
}

export async function installArtifacts(install: ManagedInstall): Promise<void> {
  const { target, version, artifacts, extract, signal, onPercent } = install
  const total = artifacts.reduce((sum, { bytes }) => sum + bytes, 0)
  const stage = `${target}.tmp`
  const archive = join(stage, "download")
  let received = 0
  try {
    await rm(stage, REMOVE)
    await mkdir(stage, { recursive: true })
    for (const artifact of artifacts) {
      signal.throwIfAborted()
      await download(artifact, archive, install, (count) => {
        received += count
        onPercent(Math.min(99, Math.floor((received / total) * 100)))
      })
      const into = join(stage, artifact.path)
      await mkdir(into, { recursive: true })
      if (artifact.file === undefined) await extract(archive, into, signal)
      else await renameWhenFree(archive, join(into, artifact.file))
    }
    await rm(archive, REMOVE)
    await writeFile(join(stage, INSTALL_MARK), JSON.stringify({ version }))
    signal.throwIfAborted()
    await rm(target, REMOVE)
    await renameWhenFree(stage, target)
  } catch (error) {
    await rm(stage, REMOVE).catch(() => undefined)
    throw error
  }
}
