import { isClientId } from "./client.ts"
import { isMediaId } from "./lote.ts"

export const CLIENT_FOLDERS_PATH = "/client-folders"

export type ClientFolderStatus =
  | {
      readonly state: "offer"
      readonly folder?: string
      readonly files: number
      readonly bytes: number
    }
  | {
      readonly state: "on"
      readonly folder: string
      readonly pending: boolean
      readonly notice?: string
    }

export interface ClientFolderPlace {
  readonly path: string
  readonly isFile: boolean
}

export type ClientFolderCommand =
  | { readonly action: "status" | "fill"; readonly clientId: string }
  | { readonly action: "locate"; readonly clientId: string; readonly pieceId?: string }

export interface FolderRefusal {
  readonly ok: false
  readonly message: string
}

export type ClientFolderOutcome =
  | { readonly ok: true; readonly status: ClientFolderStatus }
  | FolderRefusal

export type FolderPlaceOutcome =
  | { readonly ok: true; readonly place: ClientFolderPlace }
  | FolderRefusal

export type OpenFolderOutcome = { readonly ok: true } | FolderRefusal

export interface ClientFolderBridge {
  clientFolder(clientId: string): Promise<ClientFolderOutcome>
  fillClientFolder(clientId: string): Promise<ClientFolderOutcome>
  openClientFolder(clientId: string, pieceId?: string): Promise<OpenFolderOutcome>
  chooseFolder(): Promise<string | null>
}

export function parseClientFolderCommand(input: unknown): ClientFolderCommand | undefined {
  const { action, clientId, pieceId } = (input ?? {}) as Record<string, unknown>
  if (!isClientId(clientId)) return undefined
  if (action === "status" || action === "fill") return { action, clientId }
  if (action !== "locate") return undefined
  if (pieceId === undefined) return { action, clientId }
  return isMediaId(pieceId) ? { action, clientId, pieceId } : undefined
}
