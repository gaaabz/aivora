import {
  type Client,
  type ClientDraft,
  type ClientsRefusalCode,
  parseClientDraft,
} from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import { type ClientsStore, ClientsStoreError } from "./clients-store.ts"

export const CLIENTS_PATH = "/clients"
export const MAX_CLIENT_REQUEST_BYTES = 256 * 1024

const STATUS_OF: Partial<Record<ClientsRefusalCode, number>> = {
  malformed_request: 400,
  unknown_client: 404,
}

function refusal(error: ClientsRefusalCode, message: string): RouteAnswer {
  return { status: STATUS_OF[error] ?? 500, body: JSON.stringify({ error, message }) }
}

function answer(clients: () => readonly Client[]): RouteAnswer {
  try {
    return { status: 200, body: JSON.stringify({ clients: clients() }) }
  } catch (error) {
    return error instanceof ClientsStoreError
      ? refusal(error.code, error.message)
      : refusal("clients_failed", "La lista de clientes no se pudo leer.")
  }
}

export function answerClientsList(store: ClientsStore): RouteAnswer {
  return answer(() => store.list())
}

function withKeptFolder(store: ClientsStore, { folder: _, ...draft }: ClientDraft): ClientDraft {
  const folder = store.list().find(({ id }) => id === draft.id)?.folder
  return folder === undefined ? draft : { ...draft, folder }
}

export function answerClientSave(
  store: ClientsStore,
  rawBody: string,
  viaRemote = false,
): RouteAnswer {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return refusal("malformed_request", "El cliente no es válido.")
  }
  const parsed = parseClientDraft(body)
  if (!parsed.ok) return refusal("malformed_request", parsed.error)
  return answer(() => store.save(viaRemote ? withKeptFolder(store, parsed.value) : parsed.value))
}
