import { createReadStream, realpath } from "node:fs"
import { stat } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"
import { type MediaTarget, mediaPath, type StoredMime } from "@aivora/contracts"

const realPath = promisify(realpath)

export interface MediaFile {
  readonly path: string
  readonly mime: StoredMime
  readonly size: number
}

export async function findMedia(
  dir: string | undefined,
  target: MediaTarget | undefined,
): Promise<MediaFile | undefined> {
  if (dir === undefined || target === undefined) return undefined
  try {
    const [folder, ...inside] = mediaPath(target).split("/")
    const root = await realPath(join(dir, folder ?? ""))
    const path = join(root, ...inside)
    if ((await realPath(path)) !== path) return undefined
    const found = await stat(path)
    return found.isFile() ? { path, mime: target.mime, size: found.size } : undefined
  } catch {
    return undefined
  }
}

export type ByteRange = { readonly start: number; readonly end: number }

export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | undefined {
  const [, first = "", last = ""] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? []
  if (first === "" && last === "") return undefined
  if (first === "") {
    const length = Math.min(Number(last), size)
    return length === 0 ? "unsatisfiable" : { start: size - length, end: size - 1 }
  }
  const start = Number(first)
  if (last !== "" && Number(last) < start) return undefined
  if (start >= size) return "unsatisfiable"
  return { start, end: last === "" ? size - 1 : Math.min(Number(last), size - 1) }
}

export async function sendMedia(
  request: IncomingMessage,
  response: ServerResponse,
  { path, mime, size }: MediaFile,
): Promise<void> {
  const range = parseRange(request.headers.range, size)
  const headers = {
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "content-type": mime,
    "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff",
  }
  if (range === "unsatisfiable") {
    response.writeHead(416, { ...headers, "content-range": `bytes */${size}` })
    response.end()
    return
  }
  const { start, end } = range ?? { start: 0, end: size - 1 }
  response.writeHead(range === undefined ? 200 : 206, {
    ...headers,
    "content-length": end - start + 1,
    ...(range === undefined ? {} : { "content-range": `bytes ${start}-${end}/${size}` }),
  })
  if (size === 0) {
    response.end()
    return
  }
  await pipeline(createReadStream(path, { start, end }), response).catch(() => response.destroy())
}
