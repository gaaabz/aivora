import { isProviderInstanceId } from "@aivora/contracts"
import type { RouteAnswer } from "../harness-routes.ts"
import type { Mentions } from "./mentions.ts"
import type { ProviderCommands } from "./provider-commands.ts"

const MAX_SEARCH_LENGTH = 200

export interface MentionsSurface {
  readonly files: Mentions["files"]
  readonly commands: ProviderCommands
}

function json(status: number, payload: unknown): RouteAnswer {
  return { status, body: JSON.stringify(payload) }
}

export async function answerMentionFiles(
  { files }: MentionsSurface,
  query: URLSearchParams,
): Promise<RouteAnswer> {
  const search = (query.get("search") ?? "").slice(0, MAX_SEARCH_LENGTH)
  const found = await files(query.get("client") ?? "", search)
  return found === undefined ? json(404, { error: "unknown_client" }) : json(200, found)
}

export async function answerMentionCommands(
  { commands }: MentionsSurface,
  query: URLSearchParams,
): Promise<RouteAnswer> {
  const instanceId = query.get("instance")
  if (!isProviderInstanceId(instanceId)) return json(400, { error: "malformed_request" })
  try {
    return json(200, { commands: await commands(instanceId) })
  } catch {
    return json(503, { error: "commands_unavailable" })
  }
}
