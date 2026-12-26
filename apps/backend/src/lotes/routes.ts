import { type LotesRefusalCode, type LotesSnapshot, parseLoteCommand } from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import { type LotesStore, LotesStoreError } from "./lotes-store.ts"

export const LOTES_PATH = "/lotes"
export const MAX_LOTE_REQUEST_BYTES = 2 * 1024 * 1024

const STATUS_OF: Partial<Record<LotesRefusalCode, number>> = {
  malformed_request: 400,
  unknown_client: 404,
  unknown_piece: 404,
  unknown_media: 422,
  invalid_schedule: 422,
  not_allowed: 403,
  stale_revision: 409,
  invalid_transition: 409,
}

function refusal(error: LotesRefusalCode, message: string): RouteAnswer {
  return { status: STATUS_OF[error] ?? 500, body: JSON.stringify({ error, message }) }
}

function answer(snapshot: () => LotesSnapshot): RouteAnswer {
  try {
    return { status: 200, body: JSON.stringify(snapshot()) }
  } catch (error) {
    return error instanceof LotesStoreError
      ? refusal(error.code, error.message)
      : refusal("lotes_failed", "Los lotes no se pudieron leer.")
  }
}

export function answerLotesList(store: LotesStore): RouteAnswer {
  return answer(() => store.list())
}

export function answerLoteChange(store: LotesStore, rawBody: string): RouteAnswer {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return refusal("malformed_request", "El cambio del lote no es válido.")
  }
  const parsed = parseLoteCommand(body)
  if (!parsed.ok) return refusal("malformed_request", parsed.error)
  return answer(() => store.apply("person", parsed.value))
}
