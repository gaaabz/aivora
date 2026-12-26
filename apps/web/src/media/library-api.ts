import {
  type AivoraBridge,
  type ConversionProgress,
  type ImportedFile,
  LIBRARY_FILES_PATH,
  LIBRARY_PATH,
  LIBRARY_PHOTO_PATH,
  LIBRARY_REFUSALS,
  type LibraryRefusalCode,
  type LibraryRemoval,
  type MediaTarget,
  parseImportedFiles,
  SESSION_ATTACHMENTS_PATH,
} from "@aivora/contracts"

import { type PreparedImport, prepareImport } from "./prepare-import"

export type LibraryOutcome =
  | { readonly ok: true; readonly files: readonly ImportedFile[] }
  | { readonly ok: false; readonly code: LibraryRefusalCode; readonly message: string }

export const PHOTO_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"]

export interface AttachedPhoto {
  readonly filename?: string | undefined
  readonly mediaType: string
  readonly url: string
}

export interface ImportOptions {
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: ConversionProgress) => void
}

interface Refusal {
  readonly ok: false
  readonly code: LibraryRefusalCode
  readonly message: string
}

type LibraryBody = {
  files?: unknown
  error?: unknown
  message?: unknown
  progress?: ConversionProgress
} | null

const UNREACHABLE = "No se pudo contactar con la biblioteca de Aivora."

function failed(message: string): Refusal {
  return { ok: false, code: "library_failed", message }
}

function unanswered(signal: AbortSignal | null | undefined): Refusal {
  return signal?.aborted === true
    ? { ok: false, code: "cancelled", message: "Se canceló." }
    : failed(UNREACHABLE)
}

function refusalIn(body: LibraryBody): Refusal {
  const code = LIBRARY_REFUSALS.find((candidate) => candidate === body?.error)
  return code !== undefined && typeof body?.message === "string"
    ? { ok: false, code, message: body.message }
    : failed("La respuesta de la biblioteca no se pudo leer.")
}

export async function readAnswer(
  response: Response,
  onProgress?: ImportOptions["onProgress"],
): Promise<LibraryBody> {
  let waiting = ""
  let last: LibraryBody = null
  const take = (line: string): void => {
    if (line === "") return
    last = JSON.parse(line) as LibraryBody
    if (last?.progress !== undefined) onProgress?.(last.progress)
  }
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  for (;;) {
    const part = await reader?.read()
    if (part === undefined || part.done) break
    const lines = (waiting + part.value).split("\n")
    waiting = lines.pop() ?? ""
    lines.forEach(take)
  }
  take(waiting)
  return last
}

export async function askBackend(path: string, init: RequestInit = {}): Promise<Response> {
  const { aivora } = globalThis as { aivora?: Partial<AivoraBridge> }
  if (typeof aivora?.getBackendConfig !== "function") throw new Error("there is no backend")
  const { baseUrl, token } = await aivora.getBackendConfig()
  return fetch(new URL(path, baseUrl), {
    ...init,
    headers: { ...init.headers, authorization: `Bearer ${token}` },
  })
}

async function askLibrary(
  path: string,
  init?: RequestInit,
  onProgress?: ImportOptions["onProgress"],
): Promise<LibraryOutcome> {
  let body: LibraryBody
  try {
    body = await readAnswer(await askBackend(path, init), onProgress)
  } catch {
    return unanswered(init?.signal)
  }
  const files = parseImportedFiles(body?.files)
  return files.ok ? { ok: true, files: files.value } : refusalIn(body)
}

function photoConverter(signal?: AbortSignal) {
  return async (photo: Blob): Promise<PreparedImport> => {
    try {
      const response = await askBackend(LIBRARY_PHOTO_PATH, {
        method: "POST",
        body: photo,
        signal: signal ?? null,
      })
      return response.ok
        ? { ok: true, body: await response.blob() }
        : refusalIn(await readAnswer(response))
    } catch {
      return unanswered(signal)
    }
  }
}

export function attachablePhoto(photo: Blob, signal: AbortSignal): Promise<PreparedImport> {
  return prepareImport(photo, { convertPhoto: photoConverter(signal), type: "image/jpeg" })
}

export function listLibrary(): Promise<LibraryOutcome> {
  return askLibrary(LIBRARY_PATH)
}

export function removeImport(removal: LibraryRemoval): Promise<LibraryOutcome> {
  return askLibrary(LIBRARY_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(removal),
  })
}

async function send(
  owner: Record<string, string>,
  file: Blob,
  { signal, onProgress }: ImportOptions = {},
): Promise<LibraryOutcome> {
  const prepared = await prepareImport(file, { convertPhoto: photoConverter(signal) })
  if (!prepared.ok) return prepared
  const query = new URLSearchParams(owner)
  return askLibrary(
    `${LIBRARY_FILES_PATH}?${query}`,
    { method: "POST", body: prepared.body, signal: signal ?? null },
    onProgress,
  )
}

export function importFile(
  clientId: string,
  name: string,
  file: Blob,
  options?: ImportOptions,
): Promise<LibraryOutcome> {
  return send({ client: clientId, name }, file, options)
}

export async function importAttached(
  clientId: string,
  { url, filename = "Foto del chat" }: AttachedPhoto,
): Promise<LibraryOutcome> {
  try {
    return await importFile(clientId, filename, await (await fetch(url)).blob())
  } catch {
    return failed("No se pudo leer el archivo.")
  }
}

export async function offerPhotos(
  threadId: string,
  files: readonly AttachedPhoto[],
): Promise<void> {
  for (const { url, mediaType, filename = "Foto del chat" } of files) {
    if (!PHOTO_TYPES.includes(mediaType)) continue
    try {
      await send({ thread: threadId, name: filename }, await (await fetch(url)).blob())
    } catch {}
  }
}

export async function readStoredFile({ clientId, id, mime }: MediaTarget): Promise<Blob> {
  const query = new URLSearchParams({ client: clientId, id, mime })
  const response = await askBackend(`${LIBRARY_FILES_PATH}?${query}`)
  if (!response.ok) throw new Error("No se encontró el archivo en el disco.")
  return response.blob()
}

export async function readChatImage(threadId: string, id: string, mimeType: string): Promise<Blob> {
  const query = new URLSearchParams({ thread: threadId, id })
  const response = await askBackend(`${SESSION_ATTACHMENTS_PATH}?${query}`)
  if (!response.ok) throw new Error("No se encontró la imagen en el disco.")
  return new Blob([await response.arrayBuffer()], { type: mimeType })
}
