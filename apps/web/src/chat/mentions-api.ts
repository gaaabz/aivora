import {
  MENTION_COMMANDS_PATH,
  MENTION_FILES_PATH,
  type MentionCommand,
  type MentionFiles,
} from "@aivora/contracts"

import { askBackend } from "@/media/library-api"

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await askBackend(path, { signal })
  if (!response.ok) throw new Error("No se pudo leer la lista.")
  return (await response.json()) as T
}

export function findMentionFiles(
  client: string,
  search: string,
  signal: AbortSignal,
): Promise<MentionFiles> {
  return read(`${MENTION_FILES_PATH}?${new URLSearchParams({ client, search })}`, signal)
}

export async function readProviderCommands(
  instance: string,
  signal: AbortSignal,
): Promise<readonly MentionCommand[]> {
  const answer = await read<{ commands: readonly MentionCommand[] }>(
    `${MENTION_COMMANDS_PATH}?${new URLSearchParams({ instance })}`,
    signal,
  )
  return answer.commands
}
