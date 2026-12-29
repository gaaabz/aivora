import type { ConversionProgress, ImportedFile, LibraryRefusalCode } from "@aivora/contracts"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"

import { importFile, type LibraryOutcome, listLibrary, removeImport } from "@/media/library-api"

export interface ImportRun {
  readonly state: "busy" | "cancelled" | "done"
  readonly done: number
  readonly total: number
  readonly failures: readonly {
    readonly name: string
    readonly code: LibraryRefusalCode
    readonly message: string
  }[]
  readonly progress?: ConversionProgress
}

export interface Library {
  readonly files: readonly ImportedFile[]
  readonly status: "loading" | "ready" | "error"
  readonly error?: string
  readonly run: ImportRun | undefined
  readonly reload: () => Promise<void>
  readonly add: (clientId: string, files: readonly File[]) => Promise<void>
  readonly remove: (entry: ImportedFile, confirmed: boolean) => Promise<LibraryOutcome>
  readonly cancel: () => void
  readonly dismiss: () => void
}

const watchers = new Set<() => void>()
let shown: ImportRun | undefined
let stop = new AbortController()

function show(run: ImportRun | undefined): void {
  shown = run
  for (const watcher of watchers) watcher()
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}

async function add(clientId: string, files: readonly File[]): Promise<void> {
  if (shown?.state === "busy" || files.length === 0) return
  stop = new AbortController()
  const { signal } = stop
  let current: ImportRun = { state: "busy", done: 0, total: files.length, failures: [] }
  show(current)
  for (const file of files) {
    const outcome = await importFile(clientId, file.name, file, {
      signal,
      onProgress: (progress) => show({ ...current, progress }),
    })
    if (signal.aborted && !outcome.ok) break
    const failures = outcome.ok
      ? current.failures
      : [...current.failures, { name: file.name, code: outcome.code, message: outcome.message }]
    current = { ...current, done: current.done + 1, failures }
    show(current)
    if (signal.aborted) break
  }
  show({ ...current, state: signal.aborted ? "cancelled" : "done" })
}

export function useLibrary(): Library {
  const [state, setState] = useState<Pick<Library, "files" | "status" | "error">>({
    files: [],
    status: "loading",
  })
  const run = useSyncExternalStore(
    watch,
    () => shown,
    () => shown,
  )
  const added = run === undefined ? 0 : run.done - run.failures.length

  const reload = useCallback(async (): Promise<void> => {
    const outcome = await listLibrary()
    setState(({ files }) =>
      outcome.ok
        ? { files: outcome.files, status: "ready" }
        : { files, status: "error", error: outcome.message },
    )
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    if (added > 0) void reload()
  }, [added, reload])

  const remove = async (
    { clientId, file }: ImportedFile,
    confirmed: boolean,
  ): Promise<LibraryOutcome> => {
    const outcome = await removeImport({ clientId, id: file.id, confirmed })
    if (outcome.ok) setState({ files: outcome.files, status: "ready" })
    return outcome
  }

  return {
    ...state,
    run,
    reload,
    add,
    remove,
    cancel: () => stop.abort(),
    dismiss: () => show(undefined),
  }
}
