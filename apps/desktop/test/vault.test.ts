import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { VaultOutcome, VaultSnapshot } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { answerVaultRequest, createVault, maskAccount, type VaultCipher } from "../src/vault.ts"

const VALUE = "invented-value"

function cipher(owner = "me", backend?: string): VaultCipher {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`${owner}:${[...plain].reverse().join("")}`),
    decryptString: (data) => {
      const text = data.toString("utf8")
      if (!text.startsWith(`${owner}:`)) throw new Error("another user")
      return [...text.slice(owner.length + 1)].reverse().join("")
    },
    ...(backend === undefined ? {} : { getSelectedStorageBackend: () => backend }),
  }
}

let dir: string
let filePath: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "aivora-vault-"))
  filePath = join(dir, "vault.json")
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function open(own: VaultCipher = cipher(), platform: NodeJS.Platform = "win32", log?: string[]) {
  return createVault({ filePath, cipher: own, platform, onLog: (line) => log?.push(line) })
}

function snapshot(outcome: VaultOutcome): VaultSnapshot {
  if (!outcome.ok) throw new Error(outcome.refusal.message)
  return outcome.vault
}

function create(change: Record<string, unknown> = {}) {
  return { kind: "create", name: "Gemini", purpose: "media.google", value: VALUE, ...change }
}

describe("the vault", () => {
  it("saves, reads after a restart, replaces and deletes without answering the value", async () => {
    const saved = await open().change(create())
    const id = snapshot(saved).entries[0]?.id
    expect(JSON.stringify(saved)).not.toContain(VALUE)
    expect(await readFile(filePath, "utf8")).not.toContain(VALUE)
    expect(await open().resolve("media.google")).toEqual({ ok: true, value: VALUE })

    snapshot(await open().change({ kind: "confirm", id, works: true }))
    expect(snapshot(await open().list()).entries[0]?.state).toBe("works")
    const replaced = snapshot(await open().change({ kind: "replace", id, value: "second" }))
    expect(replaced.entries[0]).toMatchObject({ id, state: "unchecked" })
    expect(await open().resolve("media.google")).toEqual({ ok: true, value: "second" })

    expect(snapshot(await open().change({ kind: "delete", id })).entries).toEqual([])
    expect(await open().resolve("media.google")).toEqual({ ok: false, reason: "missing" })
    expect(await readdir(dir)).toEqual(["vault.json"])
  })

  it("gives a client its own key, the others the app-wide one, and the generic to nobody", async () => {
    const vault = open()
    snapshot(await vault.change(create({ value: "for-a", clientId: "a" })))
    expect(await vault.resolve("media.google", "b")).toEqual({ ok: false, reason: "missing" })
    expect(await vault.resolve("media.google")).toEqual({ ok: false, reason: "missing" })
    snapshot(await vault.change(create({ value: "for-all" })))
    snapshot(await vault.change(create({ purpose: "other", name: "Otra", value: "kept" })))
    expect(await vault.resolve("media.google", "a")).toEqual({ ok: true, value: "for-a" })
    expect(await vault.resolve("media.google", "b")).toEqual({ ok: true, value: "for-all" })
    expect(await vault.resolve("other")).toEqual({ ok: false, reason: "denied" })
    expect(await vault.change(create({ name: "Dos" }))).toMatchObject({
      ok: false,
      refusal: { code: "already_exists" },
    })
  })

  it("keeps a key of another user and asks to write it again", async () => {
    const id = snapshot(await open().change(create())).entries[0]?.id
    const before = await readFile(filePath, "utf8")
    const other = open(cipher("someone"))
    expect(snapshot(await other.list()).entries[0]).toMatchObject({ id, state: "unreadable" })
    expect(await other.resolve("media.google")).toEqual({ ok: false, reason: "unreadable" })
    expect(await readFile(filePath, "utf8")).toBe(before)
    snapshot(await other.change({ kind: "replace", id, value: "again" }))
    expect(await other.resolve("media.google")).toEqual({ ok: true, value: "again" })
  })

  it("refuses to decrypt a value moved to another entry", async () => {
    const vault = open()
    snapshot(await vault.change(create({ purpose: "other", value: "kept" })))
    snapshot(await vault.change(create({ name: "Dos" })))
    const file = JSON.parse(await readFile(filePath, "utf8")) as { secrets: { cipher: string }[] }
    const [first, second] = file.secrets
    if (first === undefined || second === undefined) throw new Error("two secrets expected")
    second.cipher = first.cipher
    await writeFile(filePath, JSON.stringify(file))
    expect(await vault.resolve("media.google")).toEqual({ ok: false, reason: "unreadable" })
  })

  it("sets a damaged file aside, says so and keeps working", async () => {
    for (const body of ["{", "[]", '{"version":1,"secrets":[{}]}']) {
      await writeFile(filePath, body)
      const vault = open()
      expect(snapshot(await vault.list())).toEqual({
        encryption: true,
        damaged: true,
        entries: [],
        accesses: [],
      })
      snapshot(await vault.change(create()))
      const kept = (await readdir(dir)).filter((name) => name.includes(".damaged-"))
      const bodies = await Promise.all(kept.map((name) => readFile(join(dir, name), "utf8")))
      expect(bodies).toContain(body)
    }
  })

  it("does not touch a file it cannot open", async () => {
    await mkdir(filePath)
    const log: string[] = []
    const outcome = await open(cipher(), "win32", log).change(create())
    expect(outcome).toMatchObject({ ok: false, refusal: { code: "vault_failed" } })
    expect(JSON.stringify([outcome, log])).not.toContain(VALUE)
    expect(await readdir(dir)).toEqual(["vault.json"])
  })

  it("does not save without real encryption", async () => {
    const none = { ...cipher(), isEncryptionAvailable: () => false }
    for (const vault of [open(none), open(cipher("me", "basic_text"), "linux")]) {
      const outcome = await vault.change(create())
      expect(outcome).toMatchObject({ ok: false, refusal: { code: "no_encryption" } })
      expect(snapshot(await vault.list()).encryption).toBe(false)
      expect(await readdir(dir)).toEqual([])
    }
    snapshot(await open(cipher("me", "gnome_libsecret"), "linux").change(create()))
  })

  it("keeps both changes when two arrive at once", async () => {
    const vault = open()
    await Promise.all([
      vault.change(create()),
      vault.change(create({ purpose: "other", name: "Otra" })),
    ])
    expect(snapshot(await vault.list()).entries).toHaveLength(2)
  })
})

describe("the accesses of the networks", () => {
  const ACCESS = { account: "sol.invented", password: VALUE }

  it("keeps one per client and network, encrypted, and lists only a masked account", async () => {
    expect(await open().saveAccess("a", "instagram", ACCESS)).toBe(true)
    const file = await readFile(filePath, "utf8")
    expect(file).not.toContain(VALUE)
    expect(file).not.toContain(ACCESS.account)
    const vault = open()
    expect(await vault.findAccess("a", "instagram")).toEqual(ACCESS)
    expect(await vault.findAccess("b", "instagram")).toBeUndefined()
    expect(await vault.findAccess("a", "facebook")).toBeUndefined()

    await vault.saveAccess("a", "instagram", { ...ACCESS, password: "second" })
    const listed = snapshot(await vault.list())
    expect(listed.accesses).toMatchObject([
      { network: "instagram", clientId: "a", account: "so•••", readable: true },
    ])
    expect(JSON.stringify(listed)).not.toContain("second")
    expect(JSON.stringify(listed)).not.toContain(ACCESS.account)
  })

  it("does not decrypt an access moved to another client", async () => {
    await open().saveAccess("a", "instagram", ACCESS)
    await writeFile(
      filePath,
      (await readFile(filePath, "utf8")).replace('"clientId":"a"', '"clientId":"b"'),
    )
    expect(await open().findAccess("b", "instagram")).toBeUndefined()
    expect(snapshot(await open().list()).accesses).toMatchObject([{ account: "", readable: false }])
  })

  it("deletes one by its id and all of a client, and leaves the rest", async () => {
    const vault = open()
    snapshot(await vault.change(create()))
    await vault.saveAccess("a", "instagram", ACCESS)
    await vault.saveAccess("a", "tiktok", ACCESS)
    await vault.saveAccess("b", "instagram", ACCESS)
    const id = snapshot(await vault.list()).accesses[0]?.id
    const refused = await vault.change({ kind: "replace", id, value: "x" })
    expect(refused).toMatchObject({ ok: false, refusal: { code: "unknown_secret" } })
    snapshot(await vault.change({ kind: "delete", id }))
    expect(await vault.findAccess("a", "instagram")).toBeUndefined()
    await vault.forgetAccesses("a")
    const { entries, accesses } = snapshot(await vault.list())
    expect(entries).toHaveLength(1)
    expect(accesses).toMatchObject([{ clientId: "b", network: "instagram" }])
  })

  it("loads a file saved before the accesses existed and keeps its shape", async () => {
    snapshot(await open().change(create()))
    const before = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>
    expect(Object.keys(before)).toEqual(["version", "secrets"])
    await open().saveAccess("a", "instagram", ACCESS)
    expect(await open().resolve("media.google")).toEqual({ ok: true, value: VALUE })
  })

  it("does not save without encryption", async () => {
    const vault = open({ ...cipher(), isEncryptionAvailable: () => false })
    expect(vault.canEncrypt()).toBe(false)
    expect(await vault.saveAccess("a", "instagram", ACCESS)).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })

  it("never answers one to the backend, whatever it asks for", async () => {
    const vault = open()
    await vault.saveAccess("a", "instagram", ACCESS)
    const id = snapshot(await vault.list()).accesses[0]?.id
    for (const purpose of [
      "media.google",
      "other",
      "instagram",
      "access:a:instagram",
      "access",
      id,
    ]) {
      const answer = await answerVaultRequest(
        { type: "vault.request", id: "1", purpose, clientId: "a" },
        vault,
      )
      expect(answer?.ok, String(purpose)).toBe(false)
      expect(JSON.stringify(answer)).not.toContain(VALUE)
    }
  })

  it("masks an account by its first letters", () => {
    expect(maskAccount("sol.invented")).toBe("so•••")
    expect(maskAccount("sol")).toBe("s•••")
    expect(maskAccount("invented@example.com")).toBe("in•••@example.com")
  })
})

describe("the private channel", () => {
  it("answers only vault requests, by purpose", async () => {
    const vault = open()
    snapshot(await vault.change(create()))
    expect(await answerVaultRequest({ type: "image.fit", id: "1" }, vault)).toBeUndefined()
    expect(
      await answerVaultRequest({ type: "vault.request", id: "1", purpose: "media.google" }, vault),
    ).toEqual({ type: "vault.answer", id: "1", ok: true, value: VALUE })
    expect(
      await answerVaultRequest({ type: "vault.request", id: "2", purpose: "other" }, vault),
    ).toEqual({ type: "vault.answer", id: "2", ok: false, reason: "denied" })
  })
})
