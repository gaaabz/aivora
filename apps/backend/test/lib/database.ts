import { rmSync } from "node:fs"
import { closeDatabases, databaseOf } from "../../src/database.ts"

export function removeData(dir: string): void {
  closeDatabases()
  rmSync(dir, { recursive: true, force: true })
}

export function setAsideIn(dir: string, key: string): readonly string[] {
  return databaseOf(dir)
    .prepare("SELECT body FROM records WHERE key GLOB ?")
    .all(`${key}.damaged-*`)
    .map(({ body }) => String(body))
}

export function refuseWrites(dir: string, refuse: boolean): void {
  databaseOf(dir).exec(`PRAGMA query_only = ${refuse ? "ON" : "OFF"}`)
}
