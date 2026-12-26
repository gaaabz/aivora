import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderSettings } from "@aivora/contracts"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createSecretsStore, type SecretCipher } from "../src/provider-env-store.ts"

function fakeCipher(available = true): SecretCipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${[...plain].reverse().join("")}`, "utf8"),
    decryptString: (cipher) => [...cipher.toString("utf8").slice(4)].reverse().join(""),
  }
}

function settingsWith(
  environment: { name: string; sensitive: boolean; value?: string }[],
  provider: "claude" | "codex" = "claude",
): ProviderSettings {
  return { version: 1, providers: { [provider]: { environment } } }
}

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "aivora-env-store-"))
  file = join(dir, "providers-secrets.json")
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function commit(store: ReturnType<typeof createSecretsStore>, settings: ProviderSettings) {
  const prepared = await store.prepare(settings)
  if (!prepared.ok) throw new Error(prepared.message)
  await prepared.commit()
  return prepared.secrets
}

describe("the desktop sensitive-value store", () => {
  it("round-trips a value through ciphertext, never plaintext on disk", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]))
    const raw = await readFile(file, "utf8")
    expect(raw).not.toContain("hunter2")
    const parsed = JSON.parse(raw) as {
      version: number
      instances: { claude: { API_KEY: string } }
    }
    expect(parsed.version).toBe(1)
    expect(Buffer.from(parsed.instances.claude.API_KEY, "base64").toString("utf8")).toBe(
      "enc:2retnuh",
    )
    await expect(store.decrypted()).resolves.toEqual({
      instances: { claude: { API_KEY: "hunter2" } },
      providers: { claude: { API_KEY: "hunter2" } },
    })
    await expect(store.names()).resolves.toEqual({ claude: ["API_KEY"] })
  })

  it("writes atomically and leaves no temporary file behind", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "A", sensitive: true, value: "v" }]))
    expect(await readdir(dir)).toEqual(["providers-secrets.json"])
  })

  it("rejects a sensitive value when encryption is unavailable and writes nothing", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher(false) })
    const prepared = await store.prepare(
      settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]),
    )
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) expect(prepared.message).not.toContain("hunter2")
    expect(await readdir(dir)).toEqual([])
  })

  it("keeps a stored value when the entry has no value", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]))
    const secrets = await commit(store, settingsWith([{ name: "API_KEY", sensitive: true }]))
    expect(secrets).toEqual({
      instances: { claude: { API_KEY: "hunter2" } },
      providers: { claude: { API_KEY: "hunter2" } },
    })
    await expect(store.decrypted()).resolves.toEqual({
      instances: { claude: { API_KEY: "hunter2" } },
      providers: { claude: { API_KEY: "hunter2" } },
    })
  })

  it("keeps a stored value without needing encryption", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]))
    const offline = createSecretsStore({ filePath: file, cipher: fakeCipher(false) })
    const prepared = await offline.prepare(settingsWith([{ name: "API_KEY", sensitive: true }]))
    expect(prepared.ok).toBe(true)
  })

  it("replaces a value that has a new one", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "API_KEY", sensitive: true, value: "old" }]))
    await commit(store, settingsWith([{ name: "API_KEY", sensitive: true, value: "new" }]))
    await expect(store.decrypted()).resolves.toEqual({
      instances: { claude: { API_KEY: "new" } },
      providers: { claude: { API_KEY: "new" } },
    })
  })

  it("deletes a value whose entry is removed or turned non-sensitive", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(
      store,
      settingsWith([
        { name: "A", sensitive: true, value: "a" },
        { name: "B", sensitive: true, value: "b" },
        { name: "C", sensitive: true, value: "c" },
      ]),
    )
    await commit(
      store,
      settingsWith([
        { name: "A", sensitive: true },
        { name: "B", sensitive: false, value: "plain" },
      ]),
    )
    await expect(store.decrypted()).resolves.toEqual({
      instances: { claude: { A: "a" } },
      providers: { claude: { A: "a" } },
    })
    expect(await readFile(file, "utf8")).not.toContain("plain")
    await commit(store, { version: 1, providers: {} })
    await expect(store.decrypted()).resolves.toEqual({ instances: {}, providers: {} })
  })

  it("treats a missing or unreadable file as empty", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await expect(store.decrypted()).resolves.toEqual({ instances: {}, providers: {} })
    await writeFile(file, "not json")
    await expect(store.decrypted()).resolves.toEqual({ instances: {}, providers: {} })
    await expect(store.names()).resolves.toEqual({})
  })

  it("drops a stored value it cannot decrypt instead of failing", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "A", sensitive: true, value: "a" }]))
    const broken: SecretCipher = {
      ...fakeCipher(),
      decryptString: () => {
        throw new Error("cannot decrypt hunter2")
      },
    }
    const other = createSecretsStore({ filePath: file, cipher: broken })
    await expect(other.decrypted()).resolves.toEqual({ instances: {}, providers: {} })
  })

  it("writes nothing until the prepared change is committed", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    const prepared = await store.prepare(settingsWith([{ name: "A", sensitive: true, value: "a" }]))
    expect(prepared.ok).toBe(true)
    expect(await readdir(dir)).toEqual([])
  })

  it("refuses to prepare when the stored file cannot be read, leaving it untouched", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await mkdir(file)
    const prepared = await store.prepare(
      settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]),
    )
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) expect(prepared.message).not.toContain("hunter2")
    expect((await stat(file)).isDirectory()).toBe(true)
    expect(await readdir(dir)).toEqual(["providers-secrets.json"])
  })

  it("refuses to prepare over a corrupt file, leaving it untouched", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await writeFile(file, "not json")
    const prepared = await store.prepare(
      settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]),
    )
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) expect(prepared.message).not.toContain("hunter2")
    expect(await readFile(file, "utf8")).toBe("not json")
    expect(await readdir(dir)).toEqual(["providers-secrets.json"])
  })

  it("commits two prepared changes at once without a rename failure", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    const first = await store.prepare(settingsWith([{ name: "A", sensitive: true, value: "a" }]))
    const second = await store.prepare(settingsWith([{ name: "B", sensitive: true, value: "b" }]))
    if (!first.ok || !second.ok) throw new Error("prepare")
    await expect(Promise.all([first.commit(), second.commit()])).resolves.toHaveLength(2)
    expect(await readdir(dir)).toEqual(["providers-secrets.json"])
    await expect(store.decrypted()).resolves.toEqual(second.secrets)
    await expect(store.names()).resolves.toEqual({ claude: ["B"] })
  })

  it("purges a default instance's secrets when it is removed", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "API_KEY", sensitive: true, value: "hunter2" }]))
    await expect(store.names()).resolves.toEqual({ claude: ["API_KEY"] })
    const purged = await store.purgeInstance("claude")
    expect(purged.ok).toBe(true)
    if (!purged.ok) throw new Error(purged.message)
    await purged.commit()
    await expect(store.decrypted()).resolves.toEqual({ instances: {}, providers: {} })
    await expect(store.names()).resolves.toEqual({})
    expect(await readFile(file, "utf8")).not.toContain("API_KEY")
  })

  it.skipIf(process.platform === "win32")("writes the secrets file with mode 0600", async () => {
    const store = createSecretsStore({ filePath: file, cipher: fakeCipher() })
    await commit(store, settingsWith([{ name: "A", sensitive: true, value: "a" }]))
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })
})
