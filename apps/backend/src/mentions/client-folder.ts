import { realpath } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import { join, sep } from "node:path"
import { promisify } from "node:util"
import { normalizePath } from "../scope-paths.ts"

const realPath = promisify(realpath.native)

export const FOLDER_LIMITS = { entries: 20_000, ms: 3_000, keptMs: 10_000 } as const

const SYSTEM_NAMES: ReadonlySet<string> = new Set([
  "node_modules",
  "system volume information",
  "desktop.ini",
  "thumbs.db",
])
const HIDDEN = /^[.~$]/
const UNSAFE = /[:\\]|\p{Cc}/u
const KEY_FILE = /\.(pem|key|p8|p12|pfx|ppk|kdbx?|jks|keystore|gpg|asc|ovpn|env)$/i
const KEY_NAME =
  /^(id_(rsa|dsa|ecdsa|ed25519)|env|credentials?|credenciales|secrets?|tokens?|passwords?|contraseñas?|service[-_ ]?account|client[-_]secret)([-_.]|$)/i

export function isOffered(name: string): boolean {
  return !(
    HIDDEN.test(name) ||
    UNSAFE.test(name) ||
    KEY_FILE.test(name) ||
    KEY_NAME.test(name.normalize("NFC")) ||
    SYSTEM_NAMES.has(name.toLowerCase())
  )
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`)
}

async function realDir(path: string | undefined): Promise<string | undefined> {
  return path === undefined ? undefined : realPath(path).catch(() => undefined)
}

export interface FolderListing {
  readonly paths: readonly string[]
  readonly partial: boolean
}

export async function listFolder(
  folder: string,
  privateDir?: string,
  limits: { readonly entries: number; readonly ms: number } = FOLDER_LIMITS,
): Promise<FolderListing> {
  const root = await realDir(folder)
  if (root === undefined) return { paths: [], partial: false }
  const closed = await realDir(privateDir)
  const deadline = Date.now() + limits.ms
  const paths: string[] = []
  const pending = [""]
  let seen = 0
  for (const inside of pending) {
    const dir = join(root, inside)
    if (closed !== undefined && isInside(dir, closed)) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      seen += 1
      if (seen > limits.entries || Date.now() > deadline) return { paths, partial: true }
      if (!isOffered(entry.name)) continue
      const path = inside === "" ? entry.name : `${inside}/${entry.name}`
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) paths.push(path)
    }
  }
  return { paths, partial: false }
}

export async function findFolderFile(
  folder: string,
  path: string,
  privateDir?: string,
): Promise<string | undefined> {
  if (normalizePath(path) !== path || !path.split("/").every(isOffered)) return undefined
  try {
    const full = join(await realPath(folder), ...path.split("/"))
    if ((await realPath(full)) !== full || !(await stat(full)).isFile()) return undefined
    const closed = await realDir(privateDir)
    return closed !== undefined && isInside(full, closed) ? undefined : full
  } catch {
    return undefined
  }
}

export type FolderReader = (folder: string) => Promise<FolderListing>

export function createFolderReader(privateDir?: string): FolderReader {
  const kept = new Map<string, { readonly at: number; readonly listing: Promise<FolderListing> }>()
  return (folder) => {
    const now = Date.now()
    for (const [key, { at }] of kept) if (now - at > FOLDER_LIMITS.keptMs) kept.delete(key)
    const known = kept.get(folder)
    if (known !== undefined) return known.listing
    const listing = listFolder(folder, privateDir)
    kept.set(folder, { at: now, listing })
    return listing
  }
}
