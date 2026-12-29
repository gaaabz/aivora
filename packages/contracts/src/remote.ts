import { isClientId } from "./client.ts"

export const REMOTE_PATH = "/remote"
export const REMOTE_PAIR_PATH = "/remote/pair"
export const REMOTE_SESSION_PATH = "/remote/session"
export const REMOTE_PAGE_PATH = "/vincular"
export const REMOTE_MEDIA_PATH = "/media"
export const REMOTE_MEDIA_TICKET_PATH = "/media/ticket"
export const REMOTE_KEY_ITEM = "aivora.session"
export const IDEMPOTENCY_HEADER = "idempotency-key"

export const REMOTE_NAME_LENGTH = 60

export type RemotePermission = "device" | "person"

export type RemoteTailscale =
  | "ready"
  | "missing"
  | "signed_out"
  | "stopped"
  | "no_https"
  | "busy"
  | "failed"

export interface RemoteDevice {
  readonly id: string
  readonly name: string
  readonly permission: RemotePermission
  readonly clients: readonly string[]
  readonly createdAt: string
  readonly lastUsedAt: string
}

export interface RemoteStatus {
  readonly installationId: string
  readonly enabled: boolean
  readonly tailscale: RemoteTailscale
  readonly address?: string
  readonly codeExpiresAt?: string
  readonly devices: readonly RemoteDevice[]
}

export interface RemoteCode {
  readonly code: string
  readonly url: string
  readonly expiresAt: string
}

export interface RemoteGrant {
  readonly name: string
  readonly permission: RemotePermission
  readonly clients: readonly string[]
}

export type RemoteCommand =
  | { readonly action: "enable" | "disable" | "cancel_code" }
  | ({ readonly action: "create_code" } & RemoteGrant)
  | { readonly action: "revoke"; readonly id: string }

export type RemoteOutcome =
  | { readonly ok: true; readonly status: RemoteStatus; readonly code?: RemoteCode }
  | { readonly ok: false; readonly message: string }

export interface RemoteBridge {
  remoteStatus(): Promise<RemoteOutcome>
  changeRemote(command: RemoteCommand): Promise<RemoteOutcome>
}

export interface RemotePairing {
  readonly key: string
  readonly installationId: string
  readonly pairingId: string
  readonly permission: RemotePermission
}

export interface RemoteSession {
  readonly installationId: string
  readonly pairingId: string
  readonly permission: RemotePermission
  readonly clients?: readonly { readonly id: string; readonly name: string }[]
}

export type RemoteCommandParse =
  | { readonly ok: true; readonly value: RemoteCommand }
  | { readonly ok: false; readonly error: string }

function refuse(error: string): RemoteCommandParse {
  return { ok: false, error }
}

export function parseRemoteCommand(input: unknown): RemoteCommandParse {
  if (typeof input !== "object" || input === null) return refuse("La petición no es válida.")
  const { action, id, name, permission, clients } = input as Record<string, unknown>
  if (action === "enable" || action === "disable" || action === "cancel_code") {
    return { ok: true, value: { action } }
  }
  if (action === "revoke") {
    return typeof id === "string"
      ? { ok: true, value: { action, id } }
      : refuse("El dispositivo no es válido.")
  }
  if (action !== "create_code") return refuse("Esta acción no existe.")
  const label = typeof name === "string" ? name.trim() : ""
  if (label === "") return refuse("Escribe un nombre para reconocerlo en la lista.")
  if (label.length > REMOTE_NAME_LENGTH) {
    return refuse(`El nombre debe tener ${REMOTE_NAME_LENGTH} caracteres o menos.`)
  }
  if (permission === "device") {
    return { ok: true, value: { action, name: label, permission, clients: [] } }
  }
  if (permission !== "person") return refuse("Elige un permiso.")
  if (!Array.isArray(clients) || clients.length === 0) return refuse("Elige al menos un cliente.")
  if (!clients.every(isClientId)) return refuse("La lista de clientes no es válida.")
  return { ok: true, value: { action, name: label, permission, clients: [...new Set(clients)] } }
}
