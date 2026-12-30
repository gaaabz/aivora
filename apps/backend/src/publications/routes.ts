import { type PublicationsRefusalCode, parsePublicationCommand } from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import { PublicationsError } from "./publications-store.ts"
import type { Publisher } from "./publisher.ts"

export const PUBLICATIONS_PATH = "/publications"
export const MAX_PUBLICATION_REQUEST_BYTES = 4 * 1024

const STATUS_OF: Partial<Record<PublicationsRefusalCode, number>> = {
  malformed_request: 400,
  unknown_piece: 404,
  unknown_publication: 404,
  stale_revision: 409,
  not_publishable: 409,
  already_running: 409,
}

function refusal(error: PublicationsRefusalCode, message: string): RouteAnswer {
  return { status: STATUS_OF[error] ?? 500, body: JSON.stringify({ error, message }) }
}

export function answerPublicationsList(
  publisher: Publisher,
  change: () => void = () => undefined,
): RouteAnswer {
  try {
    change()
    return { status: 200, body: JSON.stringify({ publications: publisher.list() }) }
  } catch (error) {
    return error instanceof PublicationsError
      ? refusal(error.code, error.message)
      : refusal("publications_failed", "Las publicaciones no se pudieron leer.")
  }
}

export function answerPublicationChange(publisher: Publisher, rawBody: string): RouteAnswer {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return refusal("malformed_request", "La orden de publicación no es válida.")
  }
  const parsed = parsePublicationCommand(body)
  if (!parsed.ok) return refusal("malformed_request", parsed.error)
  const command = parsed.value
  return answerPublicationsList(publisher, () => {
    if (command.kind === "start") publisher.start(command)
    else if (command.kind === "stop") publisher.stop(command.id)
    else publisher.usePage(command.id, command.name)
  })
}
