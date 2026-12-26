import type { LotesSnapshot, Piece } from "@aivora/contracts"
import { useMemo } from "react"

import { useLotes } from "./lotes-context"

export interface LiveLote {
  readonly id: string
  readonly pieces: readonly Piece[]
}

export interface ThreadLotes {
  readonly lotes: readonly LiveLote[]
  readonly error?: string | undefined
}

export function lotesOfThread(
  { lotes, pieces }: LotesSnapshot,
  threadId: string,
): readonly LiveLote[] {
  return lotes
    .filter((lote) => lote.threadId === threadId)
    .map(({ id }) => ({ id, pieces: pieces.filter((piece) => piece.loteId === id) }))
}

export function useThreadLotes(threadId: string): ThreadLotes {
  const { lotes, pieces, error } = useLotes()
  return useMemo(
    () => ({ lotes: lotesOfThread({ lotes, pieces }, threadId), error }),
    [lotes, pieces, error, threadId],
  )
}
