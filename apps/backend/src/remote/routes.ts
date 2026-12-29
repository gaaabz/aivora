import { parseRemoteCommand, type RemoteOutcome } from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import type { RemoteAccess } from "./remote-access.ts"

export const MAX_REMOTE_REQUEST_BYTES = 64 * 1024

function answer(outcome: RemoteOutcome): RouteAnswer {
  return { status: outcome.ok ? 200 : 409, body: JSON.stringify(outcome) }
}

export async function answerRemoteStatus(remote: RemoteAccess): Promise<RouteAnswer> {
  return answer({ ok: true, status: await remote.status() })
}

export async function answerRemoteCommand(
  remote: RemoteAccess,
  rawBody: string,
): Promise<RouteAnswer> {
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    body = undefined
  }
  const command = parseRemoteCommand(body)
  return command.ok
    ? answer(await remote.run(command.value))
    : { status: 400, body: JSON.stringify({ ok: false, message: command.error }) }
}
