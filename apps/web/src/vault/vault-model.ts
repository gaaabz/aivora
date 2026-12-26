import type {
  Client,
  VaultBridge,
  VaultCommand,
  VaultEntry,
  VaultOutcome,
  VaultPurpose,
  VaultSnapshot,
} from "@aivora/contracts"
import { useCallback, useEffect, useState } from "react"

export const NO_VAULT_BRIDGE_MESSAGE = "Esta ventana no puede guardar claves."
export const VAULT_FAILED_MESSAGE = "No se pudo completar el cambio. Inténtalo de nuevo."

export const PURPOSE_LABELS: Readonly<Record<VaultPurpose, string>> = {
  "media.google": "Imágenes y vídeos con Google Gemini",
  other: "Otra (Aivora solo la guarda)",
}

export const WHOLE_APP_LABEL = "Toda la app"

export function readVaultBridge(candidate: unknown): VaultBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  const { listVault, changeVault } = candidate as Partial<VaultBridge>
  return typeof listVault === "function" && typeof changeVault === "function"
    ? (candidate as VaultBridge)
    : undefined
}

export async function askVault(
  bridge: VaultBridge | undefined,
  command?: VaultCommand,
): Promise<VaultOutcome> {
  const failed = (message: string): VaultOutcome => ({
    ok: false,
    refusal: { code: "vault_failed", message },
  })
  if (bridge === undefined) return failed(NO_VAULT_BRIDGE_MESSAGE)
  try {
    return await (command === undefined ? bridge.listVault() : bridge.changeVault(command))
  } catch {
    return failed(VAULT_FAILED_MESSAGE)
  }
}

export function changeWindowVault(command?: VaultCommand): Promise<VaultOutcome> {
  return askVault(readVaultBridge((globalThis as { aivora?: unknown }).aivora), command)
}

export function ownerLabel(clientId: string | undefined, clients: readonly Client[]): string {
  if (clientId === undefined) return WHOLE_APP_LABEL
  return clients.find((client) => client.id === clientId)?.name ?? "Cliente desconocido"
}

export function entryDescription(entry: VaultEntry, clients: readonly Client[]): string {
  const changed = new Date(entry.changedAt).toLocaleDateString("es", {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
  return `${PURPOSE_LABELS[entry.purpose]} · ${ownerLabel(entry.clientId, clients)} · Último cambio: ${changed}`
}

export interface VaultState {
  readonly vault: VaultSnapshot | undefined
  readonly error: string | undefined
  readonly change: (command: VaultCommand) => Promise<string | undefined>
}

export function useVault(): VaultState {
  const [vault, setVault] = useState<VaultSnapshot>()
  const [error, setError] = useState<string>()

  const ask = useCallback(async (command?: VaultCommand): Promise<string | undefined> => {
    const outcome = await changeWindowVault(command)
    if (!outcome.ok) return outcome.refusal.message
    setVault(outcome.vault)
    setError(undefined)
    return undefined
  }, [])

  useEffect(() => {
    void ask().then(setError)
  }, [ask])

  return { vault, error, change: ask }
}
