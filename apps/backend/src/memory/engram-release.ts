import { type Artifact, fetchOfficial, InstallError } from "../managed-install.ts"
import pins from "./engram.json" with { type: "json" }

const REPOSITORY = "Gentleman-Programming/engram"
const RELEASES_URL = `https://api.github.com/repos/${REPOSITORY}/releases`
const DOWNLOADS_URL = `https://github.com/${REPOSITORY}/releases/download`
const MAX_ARCHIVE_BYTES = 200_000_000
const VERSION_TAG = /^v(\d+\.\d+\.\d+)$/

export const RELEASE_REDIRECT_HOSTS = [
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
] as const

export interface EngramPins {
  readonly version: string
  readonly targets: Readonly<Record<string, { readonly sha256: string; readonly bytes: number }>>
}

export interface EngramRelease {
  readonly version: string
  readonly artifact: Artifact
}

export const ENGRAM_PINS: EngramPins = pins

const ASSETS: Readonly<Record<string, string>> = {
  "win32-x64": "windows_amd64.zip",
  "win32-arm64": "windows_arm64.zip",
  "darwin-x64": "darwin_amd64.tar.gz",
  "darwin-arm64": "darwin_arm64.tar.gz",
  "linux-x64": "linux_amd64.tar.gz",
  "linux-arm64": "linux_arm64.tar.gz",
}

function assetName(version: string, target: string): string {
  return `engram_${version}_${ASSETS[target]}`
}

function releaseOf(
  version: string,
  target: string,
  file: { readonly sha256: string; readonly bytes: number },
): EngramRelease {
  const url = `${DOWNLOADS_URL}/v${version}/${assetName(version, target)}`
  return { version, artifact: { path: ".", url, sha256: file.sha256, bytes: file.bytes } }
}

export function pinnedRelease(target: string, from = ENGRAM_PINS): EngramRelease | undefined {
  const file = from.targets[target]
  return file === undefined ? undefined : releaseOf(from.version, target, file)
}

export async function officialRelease(
  target: string,
  request: { readonly fetch: typeof fetch; readonly signal: AbortSignal },
  wanted?: string,
): Promise<EngramRelease> {
  const answer = await fetchOfficial(
    `${RELEASES_URL}/${wanted === undefined ? "latest" : `tags/v${wanted}`}`,
    request,
  )
  const published = (await answer.json()) as {
    readonly tag_name?: unknown
    readonly assets?: readonly { readonly name?: unknown; readonly size?: unknown }[]
  } | null
  const version = VERSION_TAG.exec(String(published?.tag_name))?.[1]
  if (version === undefined || (wanted !== undefined && version !== wanted)) {
    throw new InstallError("La versión publicada de Engram no se pudo reconocer.")
  }
  const name = assetName(version, target)
  const bytes = published?.assets?.find((asset) => asset.name === name)?.size
  const list = await fetchOfficial(`${DOWNLOADS_URL}/v${version}/checksums.txt`, {
    ...request,
    redirectHosts: RELEASE_REDIRECT_HOSTS,
  })
  const sha256 = (await list.text())
    .split(/\r?\n/)
    .map((line) => /^([0-9a-f]{64}) [ *](\S+)$/.exec(line))
    .find((match) => match?.[2] === name)?.[1]
  if (
    sha256 === undefined ||
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes <= 0 ||
    bytes > MAX_ARCHIVE_BYTES
  ) {
    throw new InstallError("La versión publicada de Engram no se pudo verificar.")
  }
  return releaseOf(version, target, { sha256, bytes })
}
