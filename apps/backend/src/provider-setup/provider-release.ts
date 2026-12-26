import { chmod, rename } from "node:fs/promises"
import { join } from "node:path"
import { type Artifact, type Extract, fetchOfficial, InstallError } from "../managed-install.ts"
import { type DetectedProviderId, PROVIDER_MANIFEST } from "../providers/catalog.ts"

const CLAUDE_RELEASES = "https://downloads.claude.ai/claude-code-releases"
const CODEX_LATEST = "https://api.github.com/repos/openai/codex/releases/latest"
const CODEX_DOWNLOADS = "https://github.com/openai/codex/releases/download"
const MAX_DOWNLOAD_BYTES = 1_000_000_000
const VERSION = /^\d+\.\d+\.\d+$/
const SHA256 = /^[0-9a-f]{64}$/

const CODEX_TARGETS: Readonly<Record<string, string>> = {
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
}

export const PROVIDER_TARGETS: readonly string[] = Object.keys(CODEX_TARGETS)

export const CODEX_REDIRECT_HOSTS = [
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
] as const

export const PROVIDER_SOURCES: Readonly<Record<DetectedProviderId, string>> = {
  claude: "downloads.claude.ai",
  codex: "github.com/openai/codex",
}

export const PROVIDER_HOSTS: Readonly<Record<DetectedProviderId, readonly string[]>> = {
  claude: ["downloads.claude.ai"],
  codex: ["api.github.com", "github.com", ...CODEX_REDIRECT_HOSTS],
}

export interface ProviderRelease {
  readonly version: string
  readonly artifact: Artifact
}

interface ReleaseRequest {
  readonly fetch: typeof fetch
  readonly signal: AbortSignal
}

export function programFile(driver: DetectedProviderId, target: string): string {
  const name = `${PROVIDER_MANIFEST[driver].binary}${target.startsWith("win32") ? ".exe" : ""}`
  return driver === "codex" ? join("bin", name) : name
}

export function placeProgram(name: string): Extract {
  return async (download, into) => {
    const program = join(into, name)
    await rename(download, program)
    await chmod(program, 0o755)
  }
}

function verifiable(
  driver: DetectedProviderId,
  version: string,
  url: string,
  sha256: unknown,
  bytes: unknown,
): ProviderRelease {
  if (
    typeof sha256 !== "string" ||
    !SHA256.test(sha256) ||
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes <= 0 ||
    bytes > MAX_DOWNLOAD_BYTES
  ) {
    throw new InstallError(
      `La versión ${version} de ${PROVIDER_MANIFEST[driver].displayName} no se pudo verificar para este sistema. Inténtalo más tarde.`,
    )
  }
  return { version, artifact: { path: ".", url, sha256, bytes } }
}

function recognised(driver: DetectedProviderId, version: string | undefined): string {
  if (version !== undefined && VERSION.test(version)) return version
  throw new InstallError(
    `La versión publicada de ${PROVIDER_MANIFEST[driver].displayName} no se pudo reconocer. Inténtalo más tarde.`,
  )
}

async function claudeRelease(target: string, request: ReleaseRequest): Promise<ProviderRelease> {
  const latest = await (await fetchOfficial(`${CLAUDE_RELEASES}/latest`, request)).text()
  const version = recognised("claude", latest.trim())
  const folder = `${CLAUDE_RELEASES}/${version}`
  const manifest = (await (await fetchOfficial(`${folder}/manifest.json`, request)).json()) as {
    readonly version?: unknown
    readonly platforms?: Readonly<
      Record<string, { readonly checksum?: unknown; readonly size?: unknown }>
    >
  } | null
  const file = manifest?.version === version ? manifest.platforms?.[target] : undefined
  const url = `${folder}/${target}/${programFile("claude", target)}`
  return verifiable("claude", version, url, file?.checksum, file?.size)
}

async function codexRelease(target: string, request: ReleaseRequest): Promise<ProviderRelease> {
  const published = (await (await fetchOfficial(CODEX_LATEST, request)).json()) as {
    readonly tag_name?: unknown
    readonly assets?: readonly { readonly name?: unknown; readonly size?: unknown }[]
  } | null
  const version = recognised("codex", /^rust-v(.+)$/.exec(String(published?.tag_name))?.[1])
  const name = `codex-package-${CODEX_TARGETS[target]}.tar.gz`
  const folder = `${CODEX_DOWNLOADS}/rust-v${version}`
  const list = await fetchOfficial(`${folder}/codex-package_SHA256SUMS`, {
    ...request,
    redirectHosts: CODEX_REDIRECT_HOSTS,
  })
  const sha256 = (await list.text())
    .split(/\r?\n/)
    .map((line) => line.split(/ [ *]/))
    .find(([, file]) => file === name)?.[0]
  const bytes = published?.assets?.find((asset) => asset.name === name)?.size
  return verifiable("codex", version, `${folder}/${name}`, sha256, bytes)
}

export function latestRelease(
  driver: DetectedProviderId,
  target: string,
  request: ReleaseRequest,
): Promise<ProviderRelease> {
  return driver === "claude" ? claudeRelease(target, request) : codexRelease(target, request)
}
