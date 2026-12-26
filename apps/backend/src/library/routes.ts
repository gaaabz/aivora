import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import { join } from "node:path"
import type { Readable } from "node:stream"
import {
  isClientId,
  isMediaId,
  isSessionThreadId,
  LIBRARY_LIMITS,
  type LibraryRefusalCode,
  mediaPath,
  parseMediaTarget,
} from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import { type ImportWork, LibraryError, type LibraryStore, tooLarge } from "./library-store.ts"

export const MAX_LIBRARY_REQUEST_BYTES = 4096

export interface LibrarySurface {
  readonly store: LibraryStore
  readonly dir?: string
}

const STATUS_OF: Partial<Record<LibraryRefusalCode, number>> = {
  malformed_request: 400,
  unknown_client: 404,
  unknown_media: 404,
  too_large: 413,
  unsupported_type: 415,
  invalid_file: 422,
  in_use: 409,
  converter_missing: 409,
}

function refusal(error: unknown): RouteAnswer {
  const { code, message } =
    error instanceof LibraryError
      ? error
      : new LibraryError("library_failed", "La biblioteca no se pudo leer.")
  return { status: STATUS_OF[code] ?? 500, body: JSON.stringify({ error: code, message }) }
}

async function answer(files: () => unknown): Promise<RouteAnswer> {
  try {
    return { status: 200, body: JSON.stringify({ files: await files() }) }
  } catch (error) {
    return refusal(error)
  }
}

function malformed(): LibraryError {
  return new LibraryError("malformed_request", "La petición a la biblioteca no es válida.")
}

export function answerLibraryList({ store }: LibrarySurface): Promise<RouteAnswer> {
  return answer(() => store.all())
}

export function answerLibraryRemoval(
  { store }: LibrarySurface,
  rawBody: string,
): Promise<RouteAnswer> {
  return answer(async () => {
    let body: Record<string, unknown> | null
    try {
      body = JSON.parse(rawBody)
    } catch {
      throw malformed()
    }
    const { clientId, id, confirmed } = body ?? {}
    if (!isClientId(clientId) || !isMediaId(id)) throw malformed()
    await store.remove({ clientId, id, confirmed: confirmed === true })
    return store.all()
  })
}

export function answerLibraryImport(
  { store }: LibrarySurface,
  query: URLSearchParams,
  request: IncomingMessage,
  work: ImportWork,
): Promise<RouteAnswer> {
  return answer(async () => {
    const clientId = query.get("client")
    const threadId = query.get("thread")
    const name = query.get("name") ?? ""
    if (Number(request.headers["content-length"]) > LIBRARY_LIMITS.videoBytes) throw tooLarge()
    if (isClientId(clientId)) return [await store.add(clientId, name, request, work)]
    if (!isSessionThreadId(threadId)) throw malformed()
    await store.attach(threadId, name, request)
    return []
  })
}

export async function answerLibraryPhoto(
  { store }: LibrarySurface,
  request: IncomingMessage,
  signal: AbortSignal,
): Promise<RouteAnswer | Buffer> {
  try {
    return await store.photo(request, signal)
  } catch (error) {
    return refusal(error)
  }
}

export async function openLibraryFile(
  { dir }: LibrarySurface,
  query: URLSearchParams,
): Promise<{ readonly mime: string; readonly size: number; readonly data: Readable } | undefined> {
  const target = parseMediaTarget({
    clientId: query.get("client"),
    id: query.get("id"),
    mime: query.get("mime"),
  })
  if (dir === undefined || target === undefined) return undefined
  const path = join(dir, mediaPath(target))
  const found = await stat(path).catch(() => undefined)
  return found?.isFile()
    ? { mime: target.mime, size: found.size, data: createReadStream(path) }
    : undefined
}
