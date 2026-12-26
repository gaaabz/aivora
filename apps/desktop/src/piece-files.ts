import { lstat } from "node:fs/promises"
import { join } from "node:path"
import { mediaPath } from "@aivora/contracts"
import type { LotesClient } from "./lotes.ts"

export async function pieceFiles(
  dataDir: string,
  lotes: Pick<LotesClient, "list">,
  clientId: string,
  { pieceId, revision }: { readonly pieceId: string; readonly revision: number },
): Promise<readonly string[]> {
  const outcome = await lotes.list()
  const piece = outcome.ok
    ? outcome.pieces.find(
        (candidate) =>
          candidate.id === pieceId &&
          candidate.clientId === clientId &&
          candidate.revision === revision &&
          candidate.status === "scheduled",
      )
    : undefined
  const files = (piece?.media ?? []).map(({ id, mime }) =>
    join(dataDir, mediaPath({ clientId, id, mime })),
  )
  const present = await Promise.all(
    files.map((file) =>
      lstat(file).then(
        (stats) => stats.isFile(),
        () => false,
      ),
    ),
  )
  return present.every(Boolean) ? files : []
}
