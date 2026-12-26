import { type Dirent, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { MAIN_THREAD_ID } from "@aivora/contracts"
import { codeOf, isRecord, log, retrying } from "./stored-file.ts"

export const DATABASE_FILE = "aivora.db"
export const THREADS_DIR = "threads"

const VERSION = 1
const WAIT_MS = 5_000
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

const SCHEMA = `
  CREATE TABLE records (key TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE history (
    position INTEGER PRIMARY KEY,
    thread TEXT NOT NULL,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    body TEXT NOT NULL,
    UNIQUE (thread, kind, id)
  );
  PRAGMA user_version = ${VERSION};
`

const PUT_RECORD = `
  INSERT INTO records (key, body) VALUES (?, ?)
  ON CONFLICT (key) DO UPDATE SET body = excluded.body
`

const PUT_HISTORY = `
  INSERT INTO history (thread, kind, id, body) VALUES (?, ?, ?, ?)
  ON CONFLICT (thread, kind, id) DO UPDATE SET body = excluded.body
`

const OLD_RECORDS = [
  "clients.json",
  "lotes.json",
  "tasks.json",
  "publications.json",
  "routines.json",
  "session-state.json",
  "memory/memory.json",
]

export interface HistoryEntries {
  readonly runs?: unknown
  readonly items?: unknown
}

const databases = new Map<string, DatabaseSync>()

export function databaseOf(root: string): DatabaseSync {
  const known = databases.get(root)
  if (known !== undefined) return known
  const opened = openDatabase(root)
  databases.set(root, opened)
  return opened
}

export function closeDatabases(): void {
  for (const database of databases.values()) database.close()
  databases.clear()
}

process.once("exit", closeDatabases)

export function readRecord(root: string, key: string): Record<string, unknown> | undefined {
  const row = databaseOf(root).prepare("SELECT body FROM records WHERE key = ?").get(key)
  if (row === undefined) return undefined
  const stored = objectIn(row.body)
  if (stored === undefined) setRecordAside(root, key, "not a JSON object")
  return stored
}

export function writeRecord(root: string, key: string, body: string): boolean {
  return saved(key, () => databaseOf(root).prepare(PUT_RECORD).run(key, body))
}

export function removeRecord(root: string, key: string): boolean {
  return saved(key, () => databaseOf(root).prepare("DELETE FROM records WHERE key = ?").run(key))
}

export function setRecordAside(root: string, key: string, reason: string): void {
  const aside = `${key}.damaged-${Date.now()}`
  databaseOf(root).prepare("UPDATE records SET key = ? WHERE key = ?").run(aside, key)
  log(`${key} could not be read (${reason}); it was set aside as ${aside}`)
}

export function readHistory(root: string, thread: string): HistoryEntries | undefined {
  const rows = databaseOf(root)
    .prepare("SELECT kind, body FROM history WHERE thread = ? ORDER BY position")
    .all(thread)
  if (rows.length === 0) return undefined
  const entriesOf = (kind: string) =>
    rows.flatMap((row) => (row.kind === kind ? (objectIn(row.body) ?? []) : []))
  return { runs: entriesOf("run"), items: entriesOf("item") }
}

export function writeHistory(root: string, thread: string, entries: HistoryEntries): boolean {
  return saved(`the history of ${thread}`, () => {
    const database = databaseOf(root)
    transaction(database, () => putHistory(database, thread, entries))
  })
}

export function storedThreads(root: string): readonly string[] {
  const database = databaseOf(root)
  const chats = database.prepare("SELECT DISTINCT thread FROM history").all()
  const states = database
    .prepare("SELECT key FROM records WHERE key GLOB ?")
    .all(`${THREADS_DIR}/*/*`)
  return [
    ...new Set([
      ...chats.map(({ thread }) => String(thread)),
      ...states.flatMap(({ key }) => String(key).split("/")[1] ?? []),
    ]),
  ]
}

export function removeThread(root: string, thread: string): void {
  const database = databaseOf(root)
  transaction(database, () => {
    database.prepare("DELETE FROM history WHERE thread = ?").run(thread)
    database.prepare("DELETE FROM records WHERE key GLOB ?").run(`${THREADS_DIR}/${thread}/*`)
  })
}

function saved(what: string, change: () => void): boolean {
  try {
    change()
    return true
  } catch (error) {
    log(`${what} could not be saved (${error instanceof Error ? error.message : String(error)})`)
    return false
  }
}

function objectIn(text: unknown): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(String(text))
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function transaction(database: DatabaseSync, work: () => void): void {
  database.exec("BEGIN IMMEDIATE")
  try {
    work()
    database.exec("COMMIT")
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK")
    throw error
  }
}

function putHistory(database: DatabaseSync, thread: string, { runs, items }: HistoryEntries): void {
  const put = database.prepare(PUT_HISTORY)
  for (const [kind, entries] of [
    ["run", runs],
    ["item", items],
  ] as const) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.id !== "string") continue
      put.run(thread, kind, entry.id, JSON.stringify(entry))
    }
  }
}

function openDatabase(root: string): DatabaseSync {
  mkdirSync(root, { recursive: true })
  const file = join(root, DATABASE_FILE)
  const database = new DatabaseSync(file, { timeout: WAIT_MS })
  try {
    if (versionOf(database) > VERSION) {
      throw new Error(
        `Los datos de ${file} los guardó una versión más nueva de Aivora. No se ha cambiado nada. Actualiza Aivora para abrirlos.`,
      )
    }
    if (database.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") {
      throw damaged(file)
    }
    database.exec("PRAGMA secure_delete = ON")
    transaction(database, () => {
      if (versionOf(database) === VERSION) return
      database.exec(SCHEMA)
      importFiles(database, root)
    })
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL")
    return database
  } catch (error) {
    database.close()
    throw isDamage(error) ? damaged(file, error) : error
  }
}

function versionOf(database: DatabaseSync): number {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version)
}

function isDamage(error: unknown): boolean {
  if (!(error instanceof Error) || !("errcode" in error)) return false
  const code = Number(error.errcode) & 0xff
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
}

function damaged(file: string, cause?: unknown): Error {
  return new Error(
    `La base de datos de Aivora está dañada (${file}). No se ha cambiado nada. Guarda una copia de ese archivo antes de moverlo o borrarlo.`,
    { cause },
  )
}

function unreadable(path: string, cause: unknown): Error {
  return new Error(
    `No se pudo leer ${path} (${codeOf(cause) ?? String(cause)}). Tus datos siguen ahí, sin cambios. Cierra los programas que lo estén usando y vuelve a abrir Aivora.`,
    { cause },
  )
}

function importFiles(database: DatabaseSync, root: string): void {
  const foldersIn = (name: string) =>
    entriesIn(join(root, name)).flatMap((entry) =>
      entry.isDirectory() ? [`${name}/${entry.name}`] : [],
    )
  const transcriptsIn = (name: string) =>
    entriesIn(join(root, name)).flatMap((entry) =>
      entry.name.endsWith(".speech.json") ? [`${name}/${entry.name}`] : [],
    )
  const threads = foldersIn(THREADS_DIR)
  const media = foldersIn("media")
  const put = database.prepare(PUT_RECORD)
  for (const key of [
    ...OLD_RECORDS,
    ...threads.map((folder) => `${folder}/session-state.json`),
    ...foldersIn("brand").map((folder) => `${folder}/brand.json`),
    ...media.map((folder) => `${folder}/library.json`),
    ...media.flatMap(transcriptsIn),
  ]) {
    const stored = oldObject(join(root, key))
    if (stored !== undefined) put.run(key, JSON.stringify(stored))
  }
  for (const [thread, folder] of [
    [MAIN_THREAD_ID, "."],
    ...threads.map((name) => [name.slice(THREADS_DIR.length + 1), name] as const),
  ] as const) {
    const stored = oldObject(join(root, folder, "session-history.json"))
    if (stored !== undefined) putHistory(database, thread, stored)
  }
}

function entriesIn(folder: string): readonly Dirent[] {
  try {
    return retrying(() => readdirSync(folder, { withFileTypes: true }))
  } catch (error) {
    if (codeOf(error) === "ENOENT") return []
    throw unreadable(folder, error)
  }
}

function oldObject(file: string): Record<string, unknown> | undefined {
  let text: string
  try {
    text = retrying(() => readFileSync(file, "utf8"))
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined
    throw unreadable(file, error)
  }
  const stored = objectIn(text)
  if (stored === undefined) {
    log(`${file} could not be read (not a JSON object); it was left as it is and not imported`)
  }
  return stored
}
