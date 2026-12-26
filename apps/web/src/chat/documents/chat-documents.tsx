import { DOCUMENT_LIMITS, type PromptDocument } from "@aivora/contracts"
import { type JSX, useEffect, useRef, useState } from "react"

import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input"
import { Button } from "@/components/ui/button"

import { type ComposerFile, documentKind, isNativePdf } from "../attachments"
import type { DocumentProblem } from "./document-messages"
import { type DocumentReading, readDataUrl, readDocument } from "./read-document"

export interface ReadFile {
  readonly id: string
  readonly url: string
  readonly document: PromptDocument
}

const PROBLEMS: Readonly<Record<DocumentProblem, string>> = {
  locked: "tiene contraseña. Guárdalo sin contraseña y adjúntalo otra vez.",
  damaged: "está dañado y no se puede abrir. Prueba a guardarlo de nuevo.",
  empty: "está vacío.",
  too_large: `es demasiado grande. El máximo es ${DOCUMENT_LIMITS.fileBytes / 1024 / 1024} MB.`,
  too_dense: "es demasiado pesado para leerlo. Prueba con menos páginas o imágenes.",
  old_word: "es un Word antiguo. Guárdalo como .docx y adjúntalo otra vez.",
  slow: "tardó demasiado en leerse. Prueba con menos páginas o imágenes.",
}

export function documentProblem(name: string, problem: DocumentProblem): string {
  return `«${name}» ${PROBLEMS[problem]}`
}

export function withDocuments(
  files: readonly ComposerFile[],
  read: readonly ReadFile[],
): readonly ComposerFile[] {
  return files.map((file) => {
    const document = read.find(({ url }) => url === file.url)?.document
    return document === undefined ? file : { ...file, document }
  })
}

async function readFile(
  file: ComposerFile & { readonly id: string },
  signal: AbortSignal,
): Promise<{ readonly url: string; readonly reading: DocumentReading }> {
  const blob = await (await fetch(file.url)).blob()
  const reading = await readDocument(documentKind(file) ?? "pdf", blob, signal)
  return { url: reading.ok ? await readDataUrl(blob) : "", reading }
}

export function ChatDocuments({
  claude,
  onReading,
  onRead,
}: {
  readonly claude: boolean
  readonly onReading: (reading: boolean) => void
  readonly onRead: (read: readonly ReadFile[]) => void
}): JSX.Element | null {
  const { files, remove } = usePromptInputAttachments()
  const [read, setRead] = useState<readonly ReadFile[]>([])
  const [failures, setFailures] = useState<readonly string[]>([])
  const kept = read.filter(({ id }) => files.some((file) => file.id === id))
  const next = files.find(
    (file) => documentKind(file) !== undefined && !kept.some(({ id }) => id === file.id),
  )
  const id = next?.id
  const latest = useRef({ next, remove })
  latest.current = { next, remove }

  useEffect(() => {
    if (kept.length < read.length) setRead(kept)
    else onRead(read)
  }, [kept, read, onRead])

  useEffect(() => {
    onReading(id !== undefined)
    const file = latest.current.next
    if (id === undefined || file === undefined) return
    const stop = new AbortController()
    const fail = (problem: DocumentProblem): void => {
      latest.current.remove(id)
      const text = documentProblem(file.filename ?? "documento", problem)
      setFailures((previous) => [...previous, text])
    }
    readFile(file, stop.signal).then(
      ({ url, reading }) => {
        if (stop.signal.aborted) return
        if (!reading.ok) fail(reading.problem)
        else setRead((previous) => [...previous, { id, url, document: reading.document }])
      },
      () => {
        if (!stop.signal.aborted) fail("damaged")
      },
    )
    return () => stop.abort()
  }, [id, onReading])

  const cuts = kept.flatMap(({ id, url, document: { cut } }) => {
    const file = files.find((candidate) => candidate.id === id)
    if (cut === undefined || file === undefined) return []
    return claude && isNativePdf({ ...file, url }) ? [] : [{ id, name: file.filename, cut }]
  })
  if (next === undefined && failures.length === 0 && cuts.length === 0) return null
  return (
    <div className="flex w-full flex-col gap-2 px-4 pt-3 text-sm" data-slot-name="documents">
      {next === undefined ? null : (
        <div className="flex items-center gap-3">
          <span role="status" className="min-w-0 flex-1 truncate text-(--ink-200)">
            {`Leyendo ${next.filename ?? "el documento"}…`}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => remove(next.id)}>
            Cancelar
          </Button>
        </div>
      )}
      {cuts.map(({ id, name, cut }) => (
        <p key={id} role="status" className="m-0 break-words text-(--ink-200)">
          {`«${name}» no se envía entero. ${cut}`}
        </p>
      ))}
      {failures.length === 0 ? null : (
        <div className="flex items-start gap-3">
          <div role="alert" className="min-w-0 flex-1 break-words text-danger">
            {failures.map((text, index) => (
              <p key={`${String(index)}:${text}`} className="m-0">
                {text}
              </p>
            ))}
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setFailures([])}>
            Cerrar
          </Button>
        </div>
      )}
    </div>
  )
}
