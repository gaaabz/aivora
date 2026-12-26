import { randomUUID } from "node:crypto"
import type { VaultConsumerPurpose, VaultDenial, VaultResolution } from "@aivora/contracts"
import type { AuditLog } from "../audit-log.ts"
import type { BrowserChannelPort } from "../browser-channel.ts"

export const VAULT_TIMEOUT_MS = 10_000

export interface VaultReaderOptions {
  readonly port: BrowserChannelPort
  readonly audit: AuditLog
  readonly timeoutMs?: number
}

export interface VaultQuery {
  readonly capabilityId: string
  readonly purpose: VaultConsumerPurpose
  readonly clientId?: string
}

export type ReadSecret = (query: VaultQuery) => Promise<VaultResolution>

const DENIALS: readonly VaultDenial[] = ["denied", "missing", "unreadable", "unavailable"]
const UNAVAILABLE: VaultResolution = { ok: false, reason: "unavailable" }

function resolutionOf(message: unknown, id: string): VaultResolution | undefined {
  if (typeof message !== "object" || message === null) return undefined
  const { type, id: answered, ok, value, reason } = message as Record<string, unknown>
  if (type !== "vault.answer" || answered !== id) return undefined
  if (ok === true && typeof value === "string" && value !== "") return { ok, value }
  return { ok: false, reason: DENIALS.find((denial) => denial === reason) ?? "unavailable" }
}

export function createVaultReader(options: VaultReaderOptions): ReadSecret {
  const { port, audit } = options

  const ask = ({ purpose, clientId }: VaultQuery): Promise<VaultResolution> =>
    new Promise((resolve) => {
      const id = randomUUID()
      const settle = (resolution: VaultResolution): void => {
        clearTimeout(timer)
        release()
        resolve(resolution)
      }
      const timer = setTimeout(() => settle(UNAVAILABLE), options.timeoutMs ?? VAULT_TIMEOUT_MS)
      const release = port.onMessage((message) => {
        const resolution = resolutionOf(message, id)
        if (resolution !== undefined) settle(resolution)
      })
      const request = {
        type: "vault.request",
        id,
        purpose,
        ...(clientId === undefined ? {} : { clientId }),
      } as const
      try {
        port.send(request, () => settle(UNAVAILABLE))
      } catch {
        settle(UNAVAILABLE)
      }
    })

  return async (query) => {
    const resolution = await ask(query)
    audit.append({
      event: "secret.resolve",
      capabilityId: query.capabilityId,
      handle: query.purpose,
      outcome: resolution.ok ? "granted" : resolution.reason === "denied" ? "denied" : "missing",
    })
    return resolution
  }
}
