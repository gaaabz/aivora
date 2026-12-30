import { parseClientFolderCommand } from "@aivora/contracts"
import { ClientsStoreError } from "../clients/clients-store.ts"
import type { RouteAnswer } from "../harness-routes.ts"
import type { ClientFolders } from "./client-folders.ts"
import { FolderError } from "./folder-files.ts"

export const MAX_CLIENT_FOLDER_REQUEST_BYTES = 4096

function refusal(status: number, message: string): RouteAnswer {
  return { status, body: JSON.stringify({ ok: false, message }) }
}

export async function answerClientFolder(
  folders: ClientFolders,
  rawBody: string,
): Promise<RouteAnswer> {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    body = undefined
  }
  const command = parseClientFolderCommand(body)
  if (command === undefined) return refusal(400, "La petición de la carpeta no es válida.")
  const { action, clientId } = command
  try {
    if (action === "locate") {
      const place = await folders.locate(clientId, command.pieceId)
      return place === undefined
        ? refusal(404, "Este cliente no tiene carpeta. Elígela en Ajustes › Clientes.")
        : { status: 200, body: JSON.stringify({ ok: true, place }) }
    }
    if (action === "fill") folders.fill(clientId)
    const status = await folders.status(clientId)
    return status === undefined
      ? refusal(404, "Este cliente ya no existe.")
      : { status: 200, body: JSON.stringify({ ok: true, status }) }
  } catch (error) {
    if (error instanceof ClientsStoreError && error.code === "unknown_client") {
      return refusal(404, error.message)
    }
    return error instanceof FolderError || error instanceof ClientsStoreError
      ? refusal(409, error.message)
      : refusal(500, "No se pudo consultar la carpeta de este cliente.")
  }
}
