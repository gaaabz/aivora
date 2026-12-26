import { createHash } from "node:crypto"
import { cpSync, existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { EngramEngine } from "../../src/memory/engram-engine.ts"
import type { EngramPins } from "../../src/memory/engram-release.ts"

export const ARCHIVE = Buffer.from("engram archive")
const SHA256 = createHash("sha256").update(ARCHIVE).digest("hex")
export const PINS: EngramPins = {
  version: "1.0.0",
  targets: { "linux-x64": { sha256: SHA256, bytes: ARCHIVE.length } },
}
const programOf = (tag: string) => `engram_${tag.slice(1)}_linux_amd64.tar.gz`

export function releaseSite(changes: { sha256?: string; tag?: string } = {}) {
  const urls: string[] = []
  const tag = changes.tag ?? "v1.1.0"
  const program = programOf(tag)
  const site = (async (input: string | URL | Request) => {
    const url = String(input)
    urls.push(url)
    if (url.startsWith("https://api.github.com/")) {
      return Response.json({
        tag_name: tag,
        assets: [{ name: program, size: ARCHIVE.length }],
      })
    }
    if (url.endsWith("/checksums.txt")) {
      return new Response(`${changes.sha256 ?? SHA256}  ${program}\n`)
    }
    return new Response(ARCHIVE)
  }) as typeof fetch
  return { site, urls }
}

export function fakeEngine() {
  const calls: string[] = []
  const broken = new Set<string>()
  const exits: (() => void)[] = []
  const versionOf = (path: string) => /\d+\.\d+\.\d+/.exec(path)?.[0] ?? ""
  const step = (name: string, path: string) => {
    const call = `${name} ${versionOf(path)}`
    calls.push(call)
    if (broken.has(call)) throw new Error(call)
  }
  const engine: EngramEngine = {
    async copyStore(_binary, from, to) {
      step("copy", to.slice(-5))
      cpSync(from, to, { recursive: true })
    },
    async diagnose(_binary, store) {
      step("doctor", store.slice(-5))
    },
    async removeProject(_binary, _store, project) {
      calls.push(`remove ${project}`)
    },
    async exportNotes(_binary, _store, folder) {
      calls.push(`export ${folder}`)
      if (broken.has("export")) throw new Error("export")
    },
    async compact(store) {
      step("compact", store.slice(-5))
    },
    async serve(_binary, store, _signal, onExit) {
      const version = store.slice(-5)
      step("serve", version)
      const file = join(store, "engram.db")
      if (!existsSync(file)) writeFileSync(file, `created by ${version}`)
      exits.push(onExit)
      return {
        connection: { endpoint: "http://127.0.0.1:1", token: "private" },
        check: async (wanted) => step("health", wanted),
        stop: async () => step("stop", version),
      }
    },
  }
  return { engine, calls, broken, exits }
}
