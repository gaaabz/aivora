import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  closeDatabases,
  DATABASE_FILE,
  readHistory,
  readRecord,
  removeThread,
  storedThreads,
  writeHistory,
  writeRecord,
} from "../src/database.ts"
import { removeData } from "./lib/database.ts"

const MODULE = new URL("../src/database.ts", import.meta.url).href
const RUN = { id: "run-1", status: "completed" }
const ITEM = { id: "item-1", runId: "run-1", ordinal: 1, text: "Hola, ñandú 🌿" }
const RECORDS: Readonly<Record<string, object>> = {
  "clients.json": { version: 1, clients: [{ id: "sol" }] },
  "lotes.json": { version: 1, lotes: [], pieces: [] },
  "tasks.json": { version: 1, tasks: [] },
  "publications.json": { version: 1, publications: [] },
  "routines.json": { version: 1, routines: [] },
  "session-state.json": { thread: { title: "Hola" } },
  "threads/new-1/session-state.json": { thread: { title: "Otra" } },
  "memory/memory.json": { active: "1.0.0" },
  "media/sol/library.json": { version: 1, files: [] },
  "media/sol/v1.speech.json": { version: 1, language: "es", lines: [] },
  "brand/sol/brand.json": { version: 1, revision: 3 },
}
const HISTORIES: Readonly<Record<string, string>> = {
  main: "session-history.json",
  "new-1": "threads/new-1/session-history.json",
}

let dir: string
let log: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-database-"))
  log = ""
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    log += String(text)
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  removeData(dir)
})

function put(name: string, body: string): void {
  mkdirSync(dirname(join(dir, name)), { recursive: true })
  writeFileSync(join(dir, name), body)
}

function oldData(): Readonly<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const [name, body] of Object.entries(RECORDS)) files[name] = JSON.stringify(body, null, 2)
  for (const name of Object.values(HISTORIES)) {
    files[name] = JSON.stringify({ runs: [RUN], items: [ITEM] })
  }
  for (const [name, body] of Object.entries(files)) put(name, body)
  return files
}

function expectImported(): void {
  for (const [name, body] of Object.entries(RECORDS)) expect(readRecord(dir, name)).toEqual(body)
  for (const thread of Object.keys(HISTORIES)) {
    expect(readHistory(dir, thread)).toEqual({ runs: [RUN], items: [ITEM] })
  }
}

function runAndDie(body: string): void {
  const code = `import { writeSync } from "node:fs"
import * as data from ${JSON.stringify(MODULE)}
const dir = ${JSON.stringify(dir)}
const die = () => {
  writeSync(1, "dying")
  process.kill(process.pid, "SIGKILL")
}
${body}
console.log("alive")`
  const { stdout } = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
  })
  expect(stdout).toBe("dying")
}

describe("the first start with data from before", () => {
  it("brings everything, once, and does not touch the files", () => {
    const files = oldData()
    expectImported()
    expect([...storedThreads(dir)].sort()).toEqual(["main", "new-1"])
    for (const [name, body] of Object.entries(files)) {
      expect(readFileSync(join(dir, name), "utf8")).toBe(body)
    }
    writeRecord(dir, "tasks.json", '{"version":1,"tasks":["new"]}')
    closeDatabases()
    expect(readRecord(dir, "tasks.json")).toEqual({ version: 1, tasks: ["new"] })
  })

  it.each([...Object.keys(RECORDS), ...Object.values(HISTORIES)])(
    "opens with a damaged %s, says so and brings the others",
    (name) => {
      const files = oldData()
      const broken = files[name]?.slice(0, -1) as string
      put(name, broken)
      const found = Object.keys(RECORDS).filter((key) => readRecord(dir, key) !== undefined)
      expect(found).toEqual(Object.keys(RECORDS).filter((key) => key !== name))
      for (const [thread, file] of Object.entries(HISTORIES)) {
        expect(readHistory(dir, thread) === undefined).toBe(file === name)
      }
      expect(log).toContain(join(dir, name))
      expect(log).toContain("not imported")
      expect(readFileSync(join(dir, name), "utf8")).toBe(broken)
    },
  )

  it("keeps nothing of an import that fails half way, and tries again", () => {
    const files = oldData()
    const brand = join(dir, "brand/sol/brand.json")
    rmSync(brand)
    mkdirSync(brand)
    expect(() => readRecord(dir, "clients.json")).toThrow("Tus datos siguen ahí")
    const raw = new DatabaseSync(join(dir, DATABASE_FILE))
    expect(raw.prepare("SELECT name FROM sqlite_schema").all()).toEqual([])
    raw.close()
    rmSync(brand, { recursive: true })
    put("brand/sol/brand.json", files["brand/sol/brand.json"] as string)
    expectImported()
  })

  it("starts over after a kill in the middle", () => {
    oldData()
    runAndDie(`const parse = JSON.parse
let left = 6
JSON.parse = (text) => ((left -= 1) === 0 ? die() : parse(text))
data.databaseOf(dir)`)
    expectImported()
  })
})

describe("a database that cannot be used", () => {
  function refused(change: (file: string) => void, message: string): void {
    const file = join(dir, DATABASE_FILE)
    writeRecord(dir, "clients.json", "{}")
    closeDatabases()
    change(file)
    const before = readFileSync(file)
    expect(() => readRecord(dir, "clients.json")).toThrow(message)
    expect(writeRecord(dir, "clients.json", '{"other":true}')).toBe(false)
    expect(readFileSync(file)).toEqual(before)
  }

  it("is refused, untouched, when a newer Aivora saved it", () => {
    refused((file) => {
      const raw = new DatabaseSync(file)
      raw.exec("PRAGMA user_version = 2")
      raw.close()
    }, "versión más nueva")
  })

  it.each([
    ["is not a database", () => Buffer.from("not a database at all".repeat(50))],
    ["lost its end", (whole: Buffer) => whole.subarray(0, 4096 * 2)],
    ["has a broken page", (whole: Buffer) => Buffer.from(whole).fill(0xff, 4096, 4096 * 2)],
  ])("is refused, untouched, when it %s", (_name, damage) => {
    refused((file) => writeFileSync(file, damage(readFileSync(file))), "está dañada")
  })
})

describe("what is saved", () => {
  it("is the old value or the new one after a kill in the middle of a write", () => {
    writeHistory(dir, "main", { runs: [RUN], items: [ITEM] })
    closeDatabases()
    runAndDie(`const items = [{ id: "item-1", text: "new" }, { id: "item-2", toJSON: die }]
data.writeHistory(dir, "main", { items })`)
    expect(readHistory(dir, "main")).toEqual({ runs: [RUN], items: [ITEM] })
  })

  it("keeps the place of an entry that changes", () => {
    const second = { ...ITEM, id: "item-2", ordinal: 2 }
    writeHistory(dir, "main", { items: [ITEM, second] })
    const changed = { ...ITEM, text: "otro" }
    writeHistory(dir, "main", { items: [changed] })
    expect(readHistory(dir, "main")?.items).toEqual([changed, second])
  })

  it("leaves no text of a deleted conversation in the file", () => {
    for (const thread of ["new-1", "new-2"]) {
      const items = Array.from({ length: 80 }, (_, at) => ({
        id: `${thread}-item-${at}`,
        text: "x".repeat(500),
      }))
      put(`threads/${thread}/session-history.json`, JSON.stringify({ items }))
    }
    removeThread(dir, "new-1")
    closeDatabases()
    const file = readFileSync(join(dir, DATABASE_FILE))
    expect(file.includes("new-1-item")).toBe(false)
    expect(file.includes("new-2-item")).toBe(true)
  })

  it("goes away with its conversation and leaves the others", () => {
    for (const thread of ["new-1", "new-10"]) {
      writeRecord(dir, `threads/${thread}/session-state.json`, "{}")
      writeHistory(dir, thread, { runs: [RUN] })
    }
    removeThread(dir, "new-1")
    expect(storedThreads(dir)).toEqual(["new-10"])
    expect(readRecord(dir, "threads/new-10/session-state.json")).toEqual({})
  })

  it("lets go of its file when it closes", () => {
    writeRecord(dir, "clients.json", "{}")
    expect(existsSync(join(dir, `${DATABASE_FILE}-wal`))).toBe(true)
    closeDatabases()
    expect(existsSync(join(dir, `${DATABASE_FILE}-wal`))).toBe(false)
    renameSync(join(dir, DATABASE_FILE), join(dir, "moved.db"))
  })
})
