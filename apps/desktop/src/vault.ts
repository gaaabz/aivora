import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import {
  isClientId,
  isVaultConsumerPurpose,
  isVaultName,
  isVaultPurpose,
  parseVaultCommand,
  SOCIAL_NETWORKS,
  type SocialNetwork,
  type VaultAccess,
  type VaultAnswer,
  type VaultCommand,
  type VaultEntry,
  type VaultOutcome,
  type VaultPurpose,
  type VaultRefusalCode,
  type VaultResolution,
} from "@aivora/contracts"
import type { SecretCipher } from "./provider-env-store.ts"

export interface VaultCipher extends SecretCipher {
  getSelectedStorageBackend?(): string
}

export interface VaultOptions {
  readonly filePath: string
  readonly cipher: VaultCipher
  readonly platform?: NodeJS.Platform
  readonly now?: () => Date
  readonly onLog?: (line: string) => void
}

export interface NetworkAccess {
  readonly account: string
  readonly password: string
}

export interface AccessVault {
  canEncrypt(): boolean
  findAccess(clientId: string, network: SocialNetwork): Promise<NetworkAccess | undefined>
  saveAccess(clientId: string, network: SocialNetwork, access: NetworkAccess): Promise<boolean>
  forgetAccesses(clientId: string): Promise<void>
}

export interface Vault extends AccessVault {
  list(): Promise<VaultOutcome>
  change(command?: unknown): Promise<VaultOutcome>
  resolve(purpose: unknown, clientId?: unknown): Promise<VaultResolution>
}

interface StoredSecret {
  readonly id: string
  readonly name: string
  readonly purpose: VaultPurpose
  readonly clientId?: string
  readonly changedAt: string
  readonly works: boolean
  readonly cipher: string
}

interface StoredAccess {
  readonly id: string
  readonly network: SocialNetwork
  readonly clientId: string
  readonly changedAt: string
  readonly cipher: string
}

interface Stored {
  readonly secrets: readonly StoredSecret[]
  readonly accesses: readonly StoredAccess[]
}

const EMPTY: Stored = { secrets: [], accesses: [] }

export const NO_ENCRYPTION_MESSAGE =
  "Este equipo no ofrece un llavero seguro, así que Aivora no guarda la clave. En Linux, instala y desbloquea GNOME Keyring o KWallet y reinicia Aivora."
const FAILED_MESSAGE = "No se pudo abrir o guardar el archivo de claves. No se cambió nada."
const UNKNOWN_MESSAGE = "Esa clave ya no existe."

class VaultRefusal extends Error {
  readonly code: VaultRefusalCode

  constructor(code: VaultRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function maskAccount(account: string): string {
  const at = account.lastIndexOf("@")
  const name = at > 0 ? account.slice(0, at) : account
  return `${name.slice(0, name.length > 3 ? 2 : 1)}•••${at > 0 ? account.slice(at) : ""}`
}

function parseAccesses(input: unknown): StoredAccess[] | undefined {
  if (input === undefined) return []
  if (!Array.isArray(input)) return undefined
  const accesses = new Map<string, StoredAccess>()
  for (const entry of input as unknown[]) {
    if (!isRecord(entry)) return undefined
    const { id, clientId, changedAt, cipher } = entry
    const network = SOCIAL_NETWORKS.find((known) => known === entry.network)
    if (typeof id !== "string" || id === "" || accesses.has(id)) return undefined
    if (network === undefined || !isClientId(clientId) || typeof cipher !== "string") {
      return undefined
    }
    if (typeof changedAt !== "string" || Number.isNaN(Date.parse(changedAt))) return undefined
    accesses.set(id, { id, network, clientId, changedAt, cipher })
  }
  return [...accesses.values()]
}

function parseStored(raw: string): Stored | undefined {
  let file: unknown
  try {
    file = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!isRecord(file) || file.version !== 1 || !Array.isArray(file.secrets)) return undefined
  const secrets = new Map<string, StoredSecret>()
  for (const entry of file.secrets as unknown[]) {
    if (!isRecord(entry)) return undefined
    const { id, name, purpose, clientId, changedAt, works, cipher } = entry
    if (typeof id !== "string" || id === "" || secrets.has(id)) return undefined
    if (!isVaultName(name) || !isVaultPurpose(purpose)) return undefined
    if (clientId !== undefined && !isClientId(clientId)) return undefined
    if (typeof changedAt !== "string" || Number.isNaN(Date.parse(changedAt))) return undefined
    if (typeof works !== "boolean" || typeof cipher !== "string") return undefined
    secrets.set(id, {
      id,
      name,
      purpose,
      ...(clientId === undefined ? {} : { clientId }),
      changedAt,
      works,
      cipher,
    })
  }
  const accesses = parseAccesses(file.accesses)
  return accesses === undefined ? undefined : { secrets: [...secrets.values()], accesses }
}

function accessKey(clientId: string, network: SocialNetwork): string {
  return `access:${clientId}:${network}`
}

export function createVault(options: VaultOptions): Vault {
  const { filePath, cipher } = options
  const platform = options.platform ?? process.platform
  const now = options.now ?? (() => new Date())
  const log = options.onLog ?? (() => {})
  let damaged = false
  let queue: Promise<unknown> = Promise.resolve()

  function serialized<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work)
    queue = run.catch(() => undefined)
    return run
  }

  function encryption(): boolean {
    try {
      if (!cipher.isEncryptionAvailable()) return false
      if (platform !== "linux") return true
      const backend = cipher.getSelectedStorageBackend?.()
      return backend !== undefined && backend !== "basic_text" && backend !== "unknown"
    } catch {
      return false
    }
  }

  function encrypt(id: string, value: string): string {
    if (!encryption()) throw new VaultRefusal("no_encryption", NO_ENCRYPTION_MESSAGE)
    return cipher.encryptString(`${id}\n${value}`).toString("base64")
  }

  function decrypt({
    id,
    cipher: encoded,
  }: Pick<StoredSecret, "id" | "cipher">): string | undefined {
    try {
      const plain = cipher.decryptString(Buffer.from(encoded, "base64"))
      return plain.startsWith(`${id}\n`) ? plain.slice(id.length + 1) : undefined
    } catch {
      return undefined
    }
  }

  function readAccess({ clientId, network, cipher }: StoredAccess): NetworkAccess | undefined {
    const plain = decrypt({ id: accessKey(clientId, network), cipher })
    return plain === undefined ? undefined : (JSON.parse(plain) as NetworkAccess)
  }

  async function read(): Promise<Stored> {
    let raw: string
    try {
      raw = await readFile(filePath, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY
      throw error
    }
    const stored = parseStored(raw)
    if (stored !== undefined) return stored
    await rename(filePath, `${filePath}.damaged-${String(Date.now())}`)
    damaged = true
    log("the vault file was damaged; it was set aside and nothing was deleted")
    return EMPTY
  }

  async function write({ secrets, accesses }: Stored): Promise<void> {
    await mkdir(dirname(filePath), { recursive: true })
    const temporary = `${filePath}.${randomUUID()}.tmp`
    try {
      const file = { version: 1, secrets, ...(accesses.length === 0 ? {} : { accesses }) }
      await writeFile(temporary, `${JSON.stringify(file)}\n`, { mode: 0o600 })
      await rename(temporary, filePath)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  function apply(secrets: readonly StoredSecret[], command: VaultCommand): StoredSecret[] {
    const changedAt = now().toISOString()
    if (command.kind === "create") {
      const { name, purpose, clientId, value } = command
      const scope = secrets.filter((secret) => secret.clientId === clientId)
      if (purpose !== "other" && scope.some((secret) => secret.purpose === purpose)) {
        throw new VaultRefusal(
          "already_exists",
          "Ya hay una clave para ese uso. Sustitúyela en Ajustes › Claves.",
        )
      }
      if (scope.some((secret) => secret.name === name)) {
        throw new VaultRefusal("already_exists", "Ya hay una clave con ese nombre.")
      }
      const id = randomUUID()
      return [
        ...secrets,
        {
          id,
          name,
          purpose,
          ...(clientId === undefined ? {} : { clientId }),
          changedAt,
          works: false,
          cipher: encrypt(id, value),
        },
      ]
    }
    const target = secrets.find((secret) => secret.id === command.id)
    if (target === undefined) throw new VaultRefusal("unknown_secret", UNKNOWN_MESSAGE)
    if (command.kind === "delete") return secrets.filter((secret) => secret !== target)
    const next =
      command.kind === "replace"
        ? { ...target, changedAt, works: false, cipher: encrypt(target.id, command.value) }
        : { ...target, works: command.works }
    return secrets.map((secret) => (secret === target ? next : secret))
  }

  function outcome({ secrets, accesses: storedAccesses }: Stored): VaultOutcome {
    const available = encryption()
    const entries = secrets.map((secret): VaultEntry => {
      const { id, name, purpose, clientId, changedAt, works } = secret
      const unreadable = available && decrypt(secret) === undefined
      return {
        id,
        name,
        purpose,
        ...(clientId === undefined ? {} : { clientId }),
        changedAt,
        state: unreadable ? "unreadable" : works ? "works" : "unchecked",
      }
    })
    const accesses = storedAccesses.map((stored): VaultAccess => {
      const { id, network, clientId, changedAt } = stored
      const access = available ? readAccess(stored) : undefined
      return {
        id,
        network,
        clientId,
        account: access === undefined ? "" : maskAccount(access.account),
        changedAt,
        readable: access !== undefined,
      }
    })
    return { ok: true, vault: { encryption: available, damaged, entries, accesses } }
  }

  async function answer(work: () => Promise<Stored>): Promise<VaultOutcome> {
    try {
      return outcome(await serialized(work))
    } catch (error) {
      if (error instanceof VaultRefusal) {
        return { ok: false, refusal: { code: error.code, message: error.message } }
      }
      log("the vault could not be read or saved")
      return { ok: false, refusal: { code: "vault_failed", message: FAILED_MESSAGE } }
    }
  }

  return {
    list: () => answer(read),
    async change(input) {
      const parsed = parseVaultCommand(input)
      if (!parsed.ok) {
        return { ok: false, refusal: { code: "malformed_request", message: parsed.error } }
      }
      return answer(async () => {
        const { secrets, accesses } = await read()
        const command = parsed.value
        const kept =
          command.kind === "delete" ? accesses.filter(({ id }) => id !== command.id) : accesses
        const next =
          kept.length < accesses.length
            ? { secrets, accesses: kept }
            : { secrets: apply(secrets, command), accesses }
        await write(next)
        return next
      })
    },
    async resolve(purpose, clientId) {
      if (!isVaultConsumerPurpose(purpose)) return { ok: false, reason: "denied" }
      if (clientId !== undefined && !isClientId(clientId)) return { ok: false, reason: "denied" }
      if (!encryption()) return { ok: false, reason: "unavailable" }
      let secrets: readonly StoredSecret[]
      try {
        secrets = (await serialized(read)).secrets
      } catch {
        return { ok: false, reason: "unavailable" }
      }
      const matching = secrets.filter((secret) => secret.purpose === purpose)
      const chosen =
        matching.find((secret) => clientId !== undefined && secret.clientId === clientId) ??
        matching.find((secret) => secret.clientId === undefined)
      if (chosen === undefined) return { ok: false, reason: "missing" }
      const value = decrypt(chosen)
      return value === undefined ? { ok: false, reason: "unreadable" } : { ok: true, value }
    },
    canEncrypt: encryption,
    async findAccess(clientId, network) {
      if (!encryption()) return undefined
      const { accesses } = await serialized(read)
      const stored = accesses.find(
        (access) => access.clientId === clientId && access.network === network,
      )
      return stored === undefined ? undefined : readAccess(stored)
    },
    async saveAccess(clientId, network, { account, password }) {
      const saved = await answer(async () => {
        const { secrets, accesses } = await read()
        const isSame = (access: StoredAccess): boolean =>
          access.clientId === clientId && access.network === network
        const next: Stored = {
          secrets,
          accesses: [
            ...accesses.filter((access) => !isSame(access)),
            {
              id: accesses.find(isSame)?.id ?? randomUUID(),
              network,
              clientId,
              changedAt: now().toISOString(),
              cipher: encrypt(accessKey(clientId, network), JSON.stringify({ account, password })),
            },
          ],
        }
        await write(next)
        return next
      })
      return saved.ok
    },
    forgetAccesses: (clientId) =>
      serialized(async () => {
        const { secrets, accesses } = await read()
        const kept = accesses.filter((access) => access.clientId !== clientId)
        if (kept.length < accesses.length) await write({ secrets, accesses: kept })
      }),
  }
}

export async function answerVaultRequest(
  message: unknown,
  vault: Pick<Vault, "resolve">,
): Promise<VaultAnswer | undefined> {
  if (!isRecord(message) || message.type !== "vault.request") return undefined
  if (typeof message.id !== "string") return undefined
  const resolution = await vault.resolve(message.purpose, message.clientId)
  return { type: "vault.answer", id: message.id, ...resolution }
}
