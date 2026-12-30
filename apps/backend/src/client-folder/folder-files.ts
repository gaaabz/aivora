import { createHash } from "node:crypto"
import { createReadStream, createWriteStream, realpath } from "node:fs"
import { lstat, mkdir, open, rename, rm, stat, unlink } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as pause } from "node:timers/promises"
import { promisify } from "node:util"
import { codeOf } from "../stored-file.ts"

const realPath = promisify(realpath.native)

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)/i
const MAX_NAME = 120
const MAX_ROOT = 130
const MOVE_ATTEMPTS = 4
const MOVE_RETRY_MS = 50
const LOCKED = ["EPERM", "EACCES", "EBUSY"]

const SAFE_WORK =
  "Tu trabajo sigue guardado en Aivora, que lo copiará aquí en cuanto pueda. No tienes que repetir nada."

const PROBLEMS = {
  missing: `No se encuentra la carpeta de este cliente. Si está en un disco externo, conéctalo. Si la moviste, elígela otra vez en Ajustes › Clientes. ${SAFE_WORK}`,
  full: `El disco de la carpeta de este cliente está lleno. ${SAFE_WORK}`,
  read_only: `Aivora no puede escribir en la carpeta de este cliente: no tiene permiso o es de solo lectura. ${SAFE_WORK}`,
  busy: `Un archivo de la carpeta de este cliente está abierto en otro programa. Ciérralo para que Aivora lo actualice. ${SAFE_WORK}`,
  too_long: `La ruta de la carpeta de este cliente es demasiado larga. Elige otra más corta en Ajustes › Clientes. ${SAFE_WORK}`,
  linked: `Dentro de la carpeta de este cliente hay un enlace a otro lugar y Aivora no escribe fuera de ella. Quita el enlace o elige otra carpeta. ${SAFE_WORK}`,
  private: `La carpeta de este cliente está dentro de los datos privados de Aivora. Elige otra en Ajustes › Clientes. ${SAFE_WORK}`,
  failed: `No se pudo escribir en la carpeta de este cliente. ${SAFE_WORK}`,
} as const

export type FolderProblem = keyof typeof PROBLEMS

const PROBLEM_OF: Readonly<Record<string, FolderProblem>> = {
  ENOENT: "missing",
  ENOTDIR: "missing",
  ENODEV: "missing",
  ENXIO: "missing",
  ENOSPC: "full",
  EDQUOT: "full",
  EACCES: "read_only",
  EPERM: "read_only",
  EROFS: "read_only",
  EBUSY: "busy",
}

export class FolderError extends Error {
  readonly problem: FolderProblem

  constructor(problem: FolderProblem) {
    super(PROBLEMS[problem])
    this.problem = problem
  }
}

export function folderError(error: unknown): FolderError {
  return error instanceof FolderError
    ? error
    : new FolderError(PROBLEM_OF[codeOf(error) ?? ""] ?? "failed")
}

export function cleanName(text: string, length: number = MAX_NAME): string {
  const visible = text
    .normalize("NFC")
    .replace(/[\p{C}\s<>:"/\\|?*]+/gu, " ")
    .replace(/^[\s.~]+/, "")
  let name = ""
  for (const character of visible) {
    if (name.length + character.length > length) break
    name += character
  }
  name = name.replace(/[\s.]+$/, "")
  return RESERVED.test(name) ? `_${name}` : name
}

function isInside(path: string, dir: string): boolean {
  const inside = relative(dir, path)
  return !isAbsolute(inside) && inside.split(sep)[0] !== ".."
}

function pathIn(dir: string, name: string): string {
  const path = join(dir, name)
  if (cleanName(name) !== name || basename(path) !== name || dirname(path) !== dir) {
    throw new FolderError("failed")
  }
  return path
}

function numbered(name: string, attempt: number): string {
  return attempt === 1 ? name : `${name} (${attempt})`
}

export async function openRoot(folder: string, privateDir: string): Promise<string> {
  const root = await realPath(folder)
  if (!(await stat(root)).isDirectory()) throw new FolderError("missing")
  if (isInside(root, await realPath(privateDir))) throw new FolderError("private")
  if (root.length > MAX_ROOT) throw new FolderError("too_long")
  return root
}

export async function subfolder(root: string, path: string): Promise<string> {
  let dir = root
  for (const name of path.split("/")) {
    dir = pathIn(dir, name)
    await mkdir(dir).catch((error: unknown) => {
      if (codeOf(error) !== "EEXIST") throw error
    })
    if (!isInside(await realPath(dir), root)) throw new FolderError("linked")
  }
  return dir
}

export async function newSubfolder(root: string, parent: string, name: string): Promise<string> {
  const dir = await subfolder(root, parent)
  for (let attempt = 1; ; attempt += 1) {
    const free = numbered(name, attempt)
    try {
      await mkdir(pathIn(dir, free))
      return `${parent}/${free}`
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error
    }
  }
}

export async function findInside(root: string, path: string): Promise<string | undefined> {
  const full = join(root, ...path.split("/"))
  try {
    if ((await lstat(full)).isSymbolicLink()) return undefined
    return isInside(await realPath(full), root) ? full : undefined
  } catch {
    return undefined
  }
}

async function hashOf(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256")
  await pipeline(createReadStream(path), hash, { signal })
  return hash.digest("hex")
}

export async function writeTemporary(
  temporary: string,
  source: { readonly text: string } | { readonly path: string },
  signal: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256")
  await rm(temporary, { force: true })
  await pipeline(
    "text" in source ? Readable.from([Buffer.from(source.text)]) : createReadStream(source.path),
    async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        hash.update(chunk)
        yield chunk
      }
    },
    createWriteStream(temporary, { flags: "wx", flush: true }),
    { signal },
  )
  return hash.digest("hex")
}

export async function isUntouched(
  root: string,
  path: string,
  hash: string,
  signal: AbortSignal,
): Promise<boolean> {
  const full = await findInside(root, path)
  if (full === undefined) return false
  const before = await lstat(full)
  if (!before.isFile() || (await hashOf(full, signal)) !== hash) return false
  const after = await lstat(full)
  return after.mtimeMs === before.mtimeMs && after.size === before.size
}

async function move(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (attempt >= MOVE_ATTEMPTS || !LOCKED.includes(codeOf(error) ?? "")) throw error
      await pause(MOVE_RETRY_MS * attempt)
    }
  }
}

export async function replaceFile(root: string, path: string, temporary: string): Promise<void> {
  await move(temporary, join(root, ...path.split("/"))).catch((error: unknown) => {
    throw LOCKED.includes(codeOf(error) ?? "") ? new FolderError("busy") : error
  })
}

export async function placeFile(
  root: string,
  parent: string,
  name: string,
  extension: string,
  temporary: string,
): Promise<string> {
  const dir = await subfolder(root, parent)
  for (let attempt = 1; ; attempt += 1) {
    const file = `${numbered(name, attempt)}.${extension}`
    const full = pathIn(dir, file)
    try {
      await (await open(full, "wx")).close()
    } catch (error) {
      if (codeOf(error) === "EEXIST") continue
      throw error
    }
    try {
      await move(temporary, full)
      return `${parent}/${file}`
    } catch (error) {
      await unlink(full).catch(() => undefined)
      throw error
    }
  }
}
