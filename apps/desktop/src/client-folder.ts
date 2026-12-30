import { stat } from "node:fs/promises"
import {
  CLIENT_FOLDERS_PATH,
  type ClientFolderOutcome,
  type FolderPlaceOutcome,
  type FolderRefusal,
  type OpenFolderOutcome,
  parseClientFolderCommand,
} from "@aivora/contracts"

const TIMEOUT_MS = 30_000

export interface ClientFolderClientOptions {
  readonly baseUrl: () => string | undefined
  readonly token: () => string
  readonly origin: () => string
  readonly openFolder: (path: string) => Promise<string>
  readonly showFile: (path: string) => void
  readonly fetch?: typeof fetch
}

export interface ClientFolderClient {
  status(clientId?: unknown): Promise<ClientFolderOutcome>
  fill(clientId?: unknown): Promise<ClientFolderOutcome>
  open(clientId?: unknown, pieceId?: unknown): Promise<OpenFolderOutcome>
}

function refuse(message: string): FolderRefusal {
  return { ok: false, message }
}

export function createClientFolderClient(options: ClientFolderClientOptions): ClientFolderClient {
  const doFetch = options.fetch ?? fetch

  async function send<T extends { readonly ok: true }>(input: unknown): Promise<T | FolderRefusal> {
    const command = parseClientFolderCommand(input)
    if (command === undefined) return refuse("La petición de la carpeta no es válida.")
    const baseUrl = options.baseUrl()
    if (baseUrl === undefined) return refuse("El backend no ha arrancado.")
    try {
      const response = await doFetch(new URL(CLIENT_FOLDERS_PATH, baseUrl), {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token()}`,
          origin: options.origin(),
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      return (await response.json()) as T | FolderRefusal
    } catch {
      return refuse("No se pudo consultar la carpeta del cliente.")
    }
  }

  return {
    status: (clientId) => send({ action: "status", clientId }),
    fill: (clientId) => send({ action: "fill", clientId }),
    async open(clientId, pieceId) {
      const found = await send<Extract<FolderPlaceOutcome, { ok: true }>>({
        action: "locate",
        clientId,
        pieceId,
      })
      if (!found.ok) return found
      const { path, isFile } = found.place
      const isFolder = await stat(path).then(
        (stats) => stats.isDirectory(),
        () => undefined,
      )
      if (isFolder === undefined || isFolder === isFile) {
        return refuse("La carpeta ya no está en su sitio.")
      }
      if (isFile) options.showFile(path)
      else if ((await options.openFolder(path)) !== "") {
        return refuse("El sistema no pudo abrir la carpeta.")
      }
      return { ok: true }
    },
  }
}
