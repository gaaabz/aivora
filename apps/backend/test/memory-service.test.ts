import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { removeRecord } from "../src/database.ts"
import { realProgram } from "../src/memory/found-engram.ts"
import {
  createMemoryService,
  type MemoryService,
  type MemoryServiceOptions,
} from "../src/memory/memory-service.ts"
import { removeData } from "./lib/database.ts"
import { fakeEngine, PINS, releaseSite } from "./lib/engram.ts"

let dir: string
let open: MemoryService[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aivora-memory-"))
  open = []
  vi.spyOn(process.stderr, "write").mockReturnValue(true)
})

afterEach(async () => {
  await Promise.all(open.map((service) => service.close()))
  vi.restoreAllMocks()
  removeData(dir)
})

function memory(options: Partial<MemoryServiceOptions> = {}) {
  const fake = fakeEngine()
  const service = createMemoryService({
    dir,
    busy: () => false,
    target: "linux-x64",
    pins: PINS,
    fetch: releaseSite().site,
    extract: async () => undefined,
    engine: () => fake.engine,
    find: async () => undefined,
    ...options,
  })
  open.push(service)
  return { service, ...fake }
}

async function settled(service: MemoryService) {
  await vi.waitFor(() => {
    expect(service.status().state).not.toBe("working")
    expect(service.status().checking).toBe(false)
  })
  return service.status()
}

async function installed(options: Partial<MemoryServiceOptions> = {}) {
  const target = memory(options)
  target.service.install()
  await settled(target.service)
  await vi.waitFor(() => expect(target.service.status().checkedAt).toBeDefined())
  target.calls.length = 0
  return target
}

const stores = () => readdirSync(join(dir, "memory", "stores"))
const programs = () => readdirSync(join(dir, "suites", "engram"))

describe("the managed memory", () => {
  it("does nothing until the person accepts", async () => {
    const { site, urls } = releaseSite()
    const { service, calls } = memory({ fetch: site })
    service.start()
    expect(service.status()).toMatchObject({ state: "absent", checking: true })
    expect(service.install()).toBe(false)
    await settled(service)
    service.check()
    expect(service.repair()).toBe(false)
    expect(service.update()).toBe(false)
    expect(service.status()).toMatchObject({ state: "absent", checking: false })
    expect(urls).toEqual([])
    expect(calls).toEqual([])
  })

  it("installs, starts and verifies with one action, then looks for a newer version", async () => {
    const { service, calls } = memory()
    expect(service.install()).toBe(true)
    expect(service.install()).toBe(false)
    expect(service.status()).toMatchObject({ state: "working", task: "install" })
    expect(await settled(service)).toMatchObject({ state: "ready", version: "1.0.0" })
    expect(calls).toEqual(["serve 1.0.0", "health 1.0.0", "doctor 1.0.0"])
    expect(service.connection()).toBeDefined()
    await vi.waitFor(() => expect(service.status().latest).toBe("1.1.0"))
  })

  it("remembers the refusal and can be installed later", async () => {
    const { service } = memory()
    await service.decline()
    expect(service.status().state).toBe("declined")
    const next = memory().service
    expect(next.status().state).toBe("declined")
    next.install()
    expect((await settled(next)).state).toBe("ready")
  })

  it("stops an installation when the person prefers to wait", async () => {
    const { service } = memory({
      extract: (_archive, _into, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason))
          if (signal.aborted) reject(signal.reason)
        }),
    })
    service.install()
    await service.decline()
    expect(service.status()).toMatchObject({ state: "declined" })
    expect(service.status().error).toBeUndefined()
    expect(programs()).toEqual([])
  })

  it.each(["serve 1.0.0", "health 1.0.0", "doctor 1.0.0"])(
    "leaves nothing behind when %s fails and lets the person retry",
    async (step) => {
      const { service, broken } = memory()
      broken.add(step)
      service.install()
      const status = await settled(service)
      expect(status.state).toBe("absent")
      expect(status.error).toContain("No se pudo instalar la memoria.")
      expect(stores()).toEqual([])
      broken.clear()
      service.install()
      expect((await settled(service)).state).toBe("ready")
    },
  )

  it("starts again with the same store and finds it without its record", async () => {
    await (await installed()).service.close()
    const again = memory()
    again.service.start()
    expect((await settled(again.service)).state).toBe("ready")
    expect(again.calls).toEqual(["serve 1.0.0", "health 1.0.0"])
    await again.service.close()
    removeRecord(dir, "memory/memory.json")
    expect(memory().service.status()).toMatchObject({ state: "stopped", version: "1.0.0" })
  })
})

describe("an Engram that is already installed", () => {
  const program = () => {
    const file = join(dir, "own-engram")
    writeFileSync(file, "own program")
    return file
  }

  it.each(["1.0.0", "1.0.5"])("copies %s and downloads nothing", async (version) => {
    const { site, urls } = releaseSite()
    const file = program()
    const { service } = memory({ fetch: site, find: async () => ({ file, version }) })
    service.start()
    expect(await settled(service)).toMatchObject({ engram: { version, usable: true } })
    service.install()
    const status = await settled(service)
    expect(status).toMatchObject({ state: "ready", version })
    expect(status.engram).toBeUndefined()
    expect(urls.filter((url) => url.endsWith(".tar.gz"))).toEqual([])
    expect(readFileSync(join(dir, "suites", "engram", version, "engram"), "utf8")).toBe(
      "own program",
    )
    expect(readFileSync(file, "utf8")).toBe("own program")
  })

  it.each([{ version: "0.9.0" }, {}])("offers the download instead of %o", async (found) => {
    const file = program()
    const { service } = memory({ find: async () => ({ file, ...found }) })
    service.start()
    expect((await settled(service)).engram).toEqual({
      ...found,
      usable: false,
      ...("version" in found ? { required: "1.0.0" } : {}),
    })
    service.install()
    expect(await settled(service)).toMatchObject({ state: "ready", version: "1.0.0" })
  })

  it("searches again without a restart", async () => {
    const file = program()
    let found: { file: string; version?: string } | undefined
    const { service, calls } = memory({ find: async () => found })
    const search = async () => {
      service.look()
      expect(service.status().checking).toBe(true)
      return (await settled(service)).engram
    }
    service.start()
    expect((await settled(service)).engram).toBeUndefined()
    found = { file, version: "0.9.0" }
    expect(await search()).toEqual({ version: "0.9.0", usable: false, required: "1.0.0" })
    found = { file, version: "1.0.5" }
    expect(await search()).toEqual({ version: "1.0.5", usable: true })
    found = { file }
    expect(await search()).toEqual({ usable: false })
    found = undefined
    expect(await search()).toBeUndefined()
    expect(calls).toEqual([])
  })

  it("does not search while it installs or once it is installed", async () => {
    const find = vi.fn(async () => undefined)
    const { service } = memory({ find })
    service.install()
    service.look()
    await settled(service)
    service.look()
    expect(find).not.toHaveBeenCalled()
  })

  it("removes a copy that fails, explains it and then downloads", async () => {
    const file = program()
    const { service, broken } = memory({ find: async () => ({ file, version: "1.0.5" }) })
    service.start()
    await settled(service)
    broken.add("health 1.0.5")
    service.install()
    const status = await settled(service)
    expect(status).toMatchObject({
      state: "absent",
      engram: { version: "1.0.5", usable: false },
    })
    expect(status.error).toContain("El Engram 1.0.5 que ya tienes no sirvió")
    expect(programs()).toEqual([])
    expect(stores()).toEqual([])
    expect(readFileSync(file, "utf8")).toBe("own program")
    service.install()
    expect(await settled(service)).toMatchObject({ state: "ready", version: "1.0.0" })
  })

  it("follows a Scoop shim to the real program", () => {
    const file = program()
    writeFileSync(join(dir, "engram.exe"), "shim")
    writeFileSync(join(dir, "engram.shim"), `path = "${file}"\r\n`)
    expect(realProgram(join(dir, "engram.exe"))).toBe(realpathSync.native(file))
    expect(realProgram(file)).toBe(realpathSync.native(file))
  })
})

describe("a memory update", () => {
  it("copies the store, verifies the copy and keeps the previous one", async () => {
    const { service, calls } = await installed()
    expect(service.update()).toBe(true)
    const status = await settled(service)
    expect(status).toMatchObject({ state: "ready", version: "1.1.0" })
    expect(status.latest).toBeUndefined()
    expect(calls).toEqual([
      "stop 1.0.0",
      "copy 1.1.0",
      "serve 1.1.0",
      "health 1.1.0",
      "doctor 1.1.0",
    ])
    expect(stores()).toEqual(["1.0.0", "1.1.0"])
    expect(readFileSync(join(dir, "memory", "stores", "1.1.0", "engram.db"), "utf8")).toBe(
      "created by 1.0.0",
    )
  })

  it("is refused while a conversation runs, also after the download", async () => {
    let busy = false
    const { service, calls } = await installed({
      busy: () => busy,
      extract: async (archive) => {
        if (archive.includes("1.1.0")) busy = true
      },
    })
    service.update()
    const status = await settled(service)
    expect(status).toMatchObject({ state: "ready", version: "1.0.0" })
    expect(status.error).toContain("Hay una conversación en marcha")
    service.repair()
    expect((await settled(service)).error).toContain("Hay una conversación en marcha")
    expect(calls).toEqual([])
    expect(programs()).toEqual(["1.0.0"])
  })

  it("changes nothing when the checksum does not match", async () => {
    const { service, calls } = await installed({
      fetch: releaseSite({ sha256: "0".repeat(64) }).site,
    })
    service.update()
    const status = await settled(service)
    expect(status).toMatchObject({ state: "ready", version: "1.0.0" })
    expect(status.error).toContain("no coincide con la versión verificada")
    expect(calls).toEqual([])
  })

  it.each(["copy 1.1.0", "serve 1.1.0", "health 1.1.0", "doctor 1.1.0"])(
    "returns to the previous version and store when %s fails",
    async (step) => {
      const { service, broken, calls } = await installed()
      broken.add(step)
      service.update()
      const status = await settled(service)
      expect(status).toMatchObject({ state: "ready", version: "1.0.0" })
      expect(status.error).toContain("Sigues con la versión 1.0.0")
      expect(calls.slice(-2)).toEqual(["serve 1.0.0", "health 1.0.0"])
      expect(stores()).toEqual(["1.0.0"])
      expect(programs()).toEqual(["1.0.0"])
    },
  )

  it("does not go back to an older published version", async () => {
    const { service, calls } = await installed({ fetch: releaseSite({ tag: "v0.9.0" }).site })
    expect(service.status().latest).toBeUndefined()
    service.update()
    expect((await settled(service)).version).toBe("1.0.0")
    expect(calls).toEqual([])
  })
})

describe("the search for new versions", () => {
  it("does not repeat within the hour and says nothing when offline", async () => {
    await (await installed()).service.close()
    const offline = vi.fn(async () => {
      throw new Error("offline")
    })
    const soon = memory({ fetch: offline }).service
    soon.start()
    expect((await settled(soon)).latest).toBe("1.1.0")
    expect(offline).not.toHaveBeenCalled()
    await soon.close()
    const later = memory({ fetch: offline, now: () => Date.now() + 2 * 60 * 60 * 1000 }).service
    later.start()
    await vi.waitFor(() => expect(offline).toHaveBeenCalledOnce())
    expect((await settled(later)).error).toBeUndefined()
    later.check()
    expect((await settled(later)).error).toContain("Revisa la conexión")
  })
})

describe("a damaged memory", () => {
  it("reports a program that stops and repairs it", async () => {
    const { service, exits, broken, calls } = await installed()
    exits.at(-1)?.()
    expect(service.status()).toMatchObject({ state: "stopped" })
    expect(service.connection()).toBeUndefined()
    service.repair()
    expect((await settled(service)).state).toBe("ready")
    calls.length = 0
    broken.add("serve 1.0.0")
    service.repair()
    const status = await settled(service)
    expect(status.state).toBe("stopped")
    expect(status.error).toContain("No se pudo reparar")
    expect(calls.filter((call) => call === "serve 1.0.0")).toHaveLength(2)
    expect(existsSync(join(dir, "memory", "stores", "1.0.0", "engram.db"))).toBe(true)
  })
})

describe("the clients of the memory", () => {
  const until = (signal: AbortSignal) =>
    new Promise<string>((resolve) =>
      signal.addEventListener("abort", () => resolve("closed"), { once: true }),
    )

  it("closes every client before it stops Engram for an update", async () => {
    const { service, calls } = await installed()
    const pending = service
      .use((_connection, signal) => until(signal))
      .then((value) => void calls.push(value))
    service.update()
    expect((await settled(service)).version).toBe("1.1.0")
    await pending
    expect(calls.indexOf("closed")).toBeLessThan(calls.indexOf("stop 1.0.0"))
    expect(calls).toContain("closed")
  })

  it("refuses a client while Engram is stopped", async () => {
    const { service } = memory()
    await expect(service.use(async () => 1)).rejects.toThrow("no está disponible")
  })

  it("deletes the backup of the last update and says what it could not delete", async () => {
    const { service, broken } = await installed()
    service.update()
    await settled(service)
    expect(stores()).toHaveLength(2)
    expect(await service.purge()).toBeUndefined()
    expect(stores()).toEqual(["1.1.0"])
    expect(programs()).toEqual(["1.1.0"])
    broken.add("compact 1.1.0")
    expect(await service.purge()).toContain("restos de lo borrado")
  })

  it("copies the notes only into a folder that exists and stops when turned off", async () => {
    const { service, calls, broken } = await installed()
    expect(await service.setObsidianFolder(join(dir, "missing"))).toContain("no existe")
    expect(service.status().obsidianFolder).toBeUndefined()
    expect(await service.setObsidianFolder(dir)).toBeUndefined()
    expect(service.status().obsidianFolder).toBe(dir)
    expect(calls).toEqual([`export ${dir}`])
    broken.add("export")
    expect(await service.purge()).toContain("Obsidian")
    expect(service.status().obsidianError).toBeDefined()
    await service.setObsidianFolder(undefined)
    expect(service.status().obsidianFolder).toBeUndefined()
    expect(service.status().obsidianError).toBeUndefined()
  })
})
