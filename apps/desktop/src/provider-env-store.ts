import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type {
  ProviderEnvironmentVariable,
  ProviderInstanceId,
  ProviderSecrets,
  ProviderSettings,
  ProviderSettingsProviderId,
} from "@aivora/contracts"

export interface SecretCipher {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(cipher: Buffer): string
}

type CipherMap = Record<string, Record<string, string>>

export type PreparedSecrets =
  | { readonly ok: true; readonly secrets: ProviderSecrets; commit(): Promise<void> }
  | { readonly ok: false; readonly message: string }

export interface SecretsStore {
  prepare(settings: ProviderSettings): Promise<PreparedSecrets>
  prepareInstance(
    instanceId: ProviderInstanceId,
    environment: readonly ProviderEnvironmentVariable[],
  ): Promise<PreparedSecrets>
  purgeInstance(instanceId: ProviderInstanceId): Promise<PreparedSecrets>
  decrypted(): Promise<ProviderSecrets>
  names(): Promise<Record<string, readonly string[]>>
}

export interface SecretsStoreOptions {
  readonly filePath: string
  readonly cipher: SecretCipher
}

export const ENCRYPTION_UNAVAILABLE_MESSAGE =
  "secure storage is not available on this system, so sensitive values cannot be saved"

export const STORE_UNREADABLE_MESSAGE =
  "the stored sensitive values could not be read, so nothing was changed"

function emptyRecord(): Record<string, string> {
  return Object.create(null) as Record<string, string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function legacyProviders(values: CipherMap): ProviderSecrets["providers"] {
  const providers: { [P in ProviderSettingsProviderId]?: Record<string, string> } = {}
  for (const id of ["claude", "codex"] as ProviderSettingsProviderId[]) {
    if (values[id] !== undefined) providers[id] = values[id]
  }
  return providers
}

async function readCipherMap(filePath: string): Promise<CipherMap> {
  let raw: string
  try {
    raw = await readFile(filePath, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
  const parsed = JSON.parse(raw) as Record<string, unknown> | null
  if (!isRecord(parsed) || parsed.version !== 1) {
    throw new Error("unexpected secrets file shape")
  }
  const source = isRecord(parsed.instances)
    ? parsed.instances
    : isRecord(parsed.providers)
      ? parsed.providers
      : undefined
  if (source === undefined) throw new Error("unexpected secrets file shape")
  const result: CipherMap = {}
  for (const [instanceId, entry] of Object.entries(source)) {
    if (!isRecord(entry)) continue
    const names = emptyRecord()
    for (const [name, value] of Object.entries(entry)) {
      if (typeof value === "string") names[name] = value
    }
    result[instanceId] = names
  }
  return result
}

async function writeCipherMap(filePath: string, map: CipherMap): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify({ version: 1, instances: map })}\n`, {
      encoding: "utf8",
      mode: 0o600,
    })
    await rename(temporary, filePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function readCipherMapOrEmpty(filePath: string): Promise<CipherMap> {
  try {
    return await readCipherMap(filePath)
  } catch {
    return {}
  }
}

function tryDecrypt(cipher: SecretCipher, encoded: string): string | undefined {
  try {
    return cipher.decryptString(Buffer.from(encoded, "base64"))
  } catch {
    return undefined
  }
}

export function createSecretsStore(options: SecretsStoreOptions): SecretsStore {
  const { filePath, cipher } = options
  let writes: Promise<void> = Promise.resolve()

  const writeSerialized = (map: CipherMap): Promise<void> => {
    const run = writes.then(() => writeCipherMap(filePath, map))
    writes = run.catch(() => undefined)
    return run
  }

  function plainFrom(map: CipherMap): Record<string, Record<string, string>> {
    const instances: Record<string, Record<string, string>> = {}
    for (const [instanceId, entry] of Object.entries(map)) {
      const values = emptyRecord()
      for (const [name, encoded] of Object.entries(entry)) {
        const plain = tryDecrypt(cipher, encoded)
        if (plain !== undefined) values[name] = plain
      }
      if (Object.keys(values).length > 0) instances[instanceId] = values
    }
    return instances
  }

  async function prepareEntries(
    entries: Readonly<Record<string, readonly ProviderEnvironmentVariable[]>>,
    authoritative: boolean,
  ): Promise<PreparedSecrets> {
    let stored: CipherMap
    try {
      stored = await readCipherMap(filePath)
    } catch {
      return { ok: false, message: STORE_UNREADABLE_MESSAGE }
    }
    const nextCipher: CipherMap = {}
    const nextPlain: Record<string, Record<string, string>> = {}
    if (!authoritative) {
      for (const [instanceId, storedEntry] of Object.entries(stored)) {
        nextCipher[instanceId] = { ...storedEntry }
      }
      for (const [instanceId, entry] of Object.entries(stored)) {
        const plain = plainFrom({ [instanceId]: entry })[instanceId]
        if (plain !== undefined) nextPlain[instanceId] = plain
      }
    }
    for (const [instanceId, environment] of Object.entries(entries)) {
      const encoded = emptyRecord()
      const plain = emptyRecord()
      for (const variable of environment) {
        if (!variable.sensitive) continue
        if (variable.value !== undefined) {
          if (!cipher.isEncryptionAvailable()) {
            return { ok: false, message: ENCRYPTION_UNAVAILABLE_MESSAGE }
          }
          try {
            encoded[variable.name] = cipher.encryptString(variable.value).toString("base64")
          } catch {
            return { ok: false, message: "a sensitive value could not be encrypted" }
          }
          plain[variable.name] = variable.value
          continue
        }
        const previous = stored[instanceId]?.[variable.name]
        if (previous === undefined) continue
        encoded[variable.name] = previous
        const decoded = tryDecrypt(cipher, previous)
        if (decoded !== undefined) plain[variable.name] = decoded
      }
      if (Object.keys(encoded).length > 0) nextCipher[instanceId] = encoded
      else delete nextCipher[instanceId]
      if (Object.keys(plain).length > 0) nextPlain[instanceId] = plain
      else delete nextPlain[instanceId]
    }
    return {
      ok: true,
      secrets: { instances: nextPlain, providers: legacyProviders(nextPlain) },
      commit: () => writeSerialized(nextCipher),
    }
  }

  return {
    async names() {
      const map = await readCipherMapOrEmpty(filePath)
      const result: Record<string, readonly string[]> = {}
      for (const [instanceId, entry] of Object.entries(map)) {
        result[instanceId] = Object.keys(entry)
      }
      return result
    },

    async decrypted() {
      const map = await readCipherMapOrEmpty(filePath)
      const instances = plainFrom(map)
      return { instances, providers: legacyProviders(instances) }
    },

    async prepare(settings) {
      const entries: Record<string, readonly ProviderEnvironmentVariable[]> = {}
      if (settings.instances !== undefined) {
        for (const [instanceId, instance] of Object.entries(settings.instances)) {
          entries[instanceId] = instance.environment ?? []
        }
      } else {
        for (const [instanceId, entry] of Object.entries(settings.providers)) {
          entries[instanceId] = entry?.environment ?? []
        }
      }
      return prepareEntries(entries, true)
    },

    async prepareInstance(instanceId, environment) {
      return prepareEntries({ [instanceId]: environment }, false)
    },

    async purgeInstance(instanceId) {
      let stored: CipherMap
      try {
        stored = await readCipherMap(filePath)
      } catch {
        return { ok: false, message: STORE_UNREADABLE_MESSAGE }
      }
      const nextCipher: CipherMap = {}
      for (const [id, entry] of Object.entries(stored)) {
        if (id !== instanceId) nextCipher[id] = { ...entry }
      }
      const instances = plainFrom(nextCipher)
      return {
        ok: true,
        secrets: { instances, providers: legacyProviders(instances) },
        commit: () => writeSerialized(nextCipher),
      }
    },
  }
}
