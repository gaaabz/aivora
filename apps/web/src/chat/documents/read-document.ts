import {
  base64Size,
  DOCUMENT_LIMITS,
  type DocumentPicture,
  type PromptDocument,
} from "@aivora/contracts"

import type {
  DocumentKind,
  DocumentMessage,
  DocumentProblem,
  DocumentRequest,
} from "./document-messages"

export const READ_TIMEOUT_MS = 60_000

export type DocumentReading =
  | { readonly ok: true; readonly document: PromptDocument }
  | { readonly ok: false; readonly problem: DocumentProblem }

export type DocumentWorker = Pick<Worker, "postMessage" | "terminate" | "onmessage" | "onerror">

function startWorker(): DocumentWorker {
  return new Worker(new URL("./document-worker.ts", import.meta.url), { type: "module" })
}

export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

async function pictureOf(name: string, blob: Blob): Promise<DocumentPicture> {
  const url = await readDataUrl(blob)
  const mimeType = blob.type === "image/png" ? "image/png" : "image/jpeg"
  return { name, mimeType, data: url.slice(url.indexOf(",") + 1) }
}

export async function assembleDocument(
  messages: readonly DocumentMessage[],
): Promise<PromptDocument> {
  const cuts: string[] = []
  let text = ""
  let bytes = 0
  const pictures: DocumentPicture[] = []
  const left: string[] = []
  for (const message of messages) {
    if (message.type === "text") text += message.text
    if (message.type === "cut") cuts.push(message.text)
    if (message.type !== "picture") continue
    const picture = await pictureOf(message.name, message.blob)
    const size = base64Size(picture.data)
    if (left.length > 0 || bytes + size > DOCUMENT_LIMITS.picturesBytes) left.push(picture.name)
    else {
      bytes += size
      pictures.push(picture)
    }
  }
  if (left.length > 0) cuts.push(`No caben las imágenes desde «${left[0]}».`)
  if (text.length > DOCUMENT_LIMITS.textLength) {
    cuts.push("El texto es muy largo y falta el final.")
    text = text.slice(0, DOCUMENT_LIMITS.textLength)
  }
  return {
    text: text.trim(),
    pictures,
    ...(cuts.length === 0 ? {} : { cut: cuts.join(" ").slice(0, DOCUMENT_LIMITS.cutLength) }),
  }
}

export async function readDocument(
  kind: DocumentKind,
  file: Blob,
  signal: AbortSignal,
  start: () => DocumentWorker = startWorker,
): Promise<DocumentReading> {
  if (file.size === 0) return { ok: false, problem: "empty" }
  if (file.size > DOCUMENT_LIMITS.fileBytes) return { ok: false, problem: "too_large" }
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const worker = start()
  const messages: DocumentMessage[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop = (): void => undefined
  try {
    const problem = await new Promise<DocumentProblem | undefined>((resolve, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener("abort", stop, { once: true })
      timer = setTimeout(() => resolve("slow"), READ_TIMEOUT_MS)
      worker.onerror = () => resolve("too_dense")
      worker.onmessage = ({ data }: MessageEvent<DocumentMessage>) => {
        if (data.type === "done") resolve(undefined)
        else if (data.type === "failed") resolve(data.problem)
        else messages.push(data)
      }
      worker.postMessage({ kind, bytes } satisfies DocumentRequest, [bytes.buffer])
    })
    if (problem !== undefined) {
      const stopped = problem === "slow" || problem === "too_dense"
      if (!stopped || !messages.some(({ type }) => type !== "cut")) return { ok: false, problem }
      messages.push({ type: "cut", text: "Es muy pesado y no se pudo leer hasta el final." })
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
    worker.terminate()
  }
  return { ok: true, document: await assembleDocument(messages) }
}
