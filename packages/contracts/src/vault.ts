import { isClientId } from "./client.ts"
import type { SocialNetwork } from "./social-post.ts"

export const VAULT_PURPOSES = ["media.google", "other"] as const

export type VaultPurpose = (typeof VAULT_PURPOSES)[number]
export type VaultConsumerPurpose = Exclude<VaultPurpose, "other">

export const VAULT_LIMITS = {
  nameLength: 80,
  valueLength: 8192,
} as const

export type VaultEntryState = "unchecked" | "works" | "unreadable"

export interface VaultEntry {
  readonly id: string
  readonly name: string
  readonly purpose: VaultPurpose
  readonly clientId?: string
  readonly changedAt: string
  readonly state: VaultEntryState
}

export interface VaultAccess {
  readonly id: string
  readonly network: SocialNetwork
  readonly clientId: string
  readonly account: string
  readonly changedAt: string
  readonly readable: boolean
}

export interface VaultSnapshot {
  readonly encryption: boolean
  readonly damaged: boolean
  readonly entries: readonly VaultEntry[]
  readonly accesses: readonly VaultAccess[]
}

export interface VaultSecretDraft {
  readonly name: string
  readonly purpose: VaultPurpose
  readonly clientId?: string
  readonly value: string
}

export type VaultCommand =
  | ({ readonly kind: "create" } & VaultSecretDraft)
  | { readonly kind: "replace"; readonly id: string; readonly value: string }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "confirm"; readonly id: string; readonly works: boolean }

export type VaultRefusalCode =
  | "malformed_request"
  | "no_encryption"
  | "already_exists"
  | "unknown_secret"
  | "vault_failed"

export type VaultOutcome =
  | { readonly ok: true; readonly vault: VaultSnapshot }
  | {
      readonly ok: false
      readonly refusal: { readonly code: VaultRefusalCode; readonly message: string }
    }

export interface VaultBridge {
  listVault(): Promise<VaultOutcome>
  changeVault(command: VaultCommand): Promise<VaultOutcome>
}

export interface VaultRequest {
  readonly type: "vault.request"
  readonly id: string
  readonly purpose: VaultConsumerPurpose
  readonly clientId?: string
}

export type VaultDenial = "denied" | "missing" | "unreadable" | "unavailable"

export type VaultResolution =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: VaultDenial }

export type VaultAnswer = { readonly type: "vault.answer"; readonly id: string } & VaultResolution

export type VaultParseResult =
  | { readonly ok: true; readonly value: VaultCommand }
  | { readonly ok: false; readonly error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function refuse(error: string): VaultParseResult {
  return { ok: false, error }
}

export function isVaultPurpose(value: unknown): value is VaultPurpose {
  return VAULT_PURPOSES.some((purpose) => purpose === value)
}

export function isVaultConsumerPurpose(value: unknown): value is VaultConsumerPurpose {
  return isVaultPurpose(value) && value !== "other"
}

export function isVaultName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.trim() === value &&
    value.length <= VAULT_LIMITS.nameLength
  )
}

export function parseVaultCommand(input: unknown): VaultParseResult {
  if (!isRecord(input)) return refuse("El cambio de la clave no es válido.")
  const { kind, id, purpose, clientId, works } = input
  const value = typeof input.value === "string" ? input.value.trim() : ""
  if (kind === "create" || kind === "replace") {
    if (value === "") return refuse("Escribe la clave.")
    if (value.length > VAULT_LIMITS.valueLength) return refuse("La clave es demasiado larga.")
  }
  if (kind === "create") {
    const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : ""
    if (name === "") return refuse("El nombre es obligatorio.")
    if (!isVaultName(name)) {
      return refuse(`El nombre debe tener ${VAULT_LIMITS.nameLength} caracteres o menos.`)
    }
    if (name.includes(value)) return refuse("El nombre no puede contener la clave.")
    if (!isVaultPurpose(purpose)) return refuse("Elige para qué se usa la clave.")
    if (clientId !== undefined && !isClientId(clientId)) return refuse("El cliente no es válido.")
    return {
      ok: true,
      value: { kind, name, purpose, ...(clientId === undefined ? {} : { clientId }), value },
    }
  }
  if (typeof id !== "string" || id === "") return refuse("La clave no es válida.")
  if (kind === "replace") return { ok: true, value: { kind, id, value } }
  if (kind === "delete") return { ok: true, value: { kind, id } }
  if (kind === "confirm" && typeof works === "boolean") {
    return { ok: true, value: { kind, id, works } }
  }
  return refuse("El cambio de la clave no es válido.")
}
