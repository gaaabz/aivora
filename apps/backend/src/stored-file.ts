import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

const FILE_ATTEMPTS = 4
const FILE_RETRY_MS = 25

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function codeOf(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === "string" ? error.code : undefined
}

export function log(message: string): void {
  process.stderr.write(`aivora-backend: ${message}\n`)
}

export function retrying<T>(action: () => T): T {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return action()
    } catch (error) {
      if (attempt >= FILE_ATTEMPTS || codeOf(error) === "ENOENT") throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FILE_RETRY_MS * attempt)
    }
  }
}

function setAside(file: string, reason: string): void {
  const aside = `${file}.damaged-${Date.now()}`
  retrying(() => renameSync(file, aside))
  log(`${file} could not be read (${reason}); it was set aside as ${aside}`)
}

export function readStored(file: string): Record<string, unknown> | undefined {
  let reason: string
  try {
    const parsed: unknown = JSON.parse(retrying(() => readFileSync(file, "utf8")))
    if (isRecord(parsed)) return parsed
    reason = "not a JSON object"
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined
    reason = codeOf(error) ?? "not valid JSON"
  }
  setAside(file, reason)
  return undefined
}

export function writeStored(file: string, body: string | Uint8Array): boolean {
  const temporary = `${file}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    retrying(() => {
      writeFileSync(temporary, body)
      renameSync(temporary, file)
    })
    return true
  } catch (error) {
    log(`${file} could not be saved (${codeOf(error) ?? String(error)})`)
    return false
  }
}
