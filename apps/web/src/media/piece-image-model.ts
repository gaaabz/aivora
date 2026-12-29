import {
  type MediaBridge,
  type MediaTarget,
  type Piece,
  type PieceMediaFile,
  withMediaVersion,
} from "@aivora/contracts"

import type { ChangeLote } from "@/lotes/lotes-store"
import { pieceContent } from "@/lotes/piece-actions"

import { readStoredFile } from "./library-api"

export const NO_MEDIA_BRIDGE_MESSAGE = "Esta ventana no puede abrir los archivos."

export type LoadedImage =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly src: string }
  | { readonly status: "error"; readonly message: string }

export function readMediaBridge(candidate: unknown): MediaBridge | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined
  return typeof (candidate as Partial<MediaBridge>).readMedia === "function"
    ? (candidate as MediaBridge)
    : undefined
}

export async function loadImage(
  bridge: MediaBridge | undefined,
  target: MediaTarget,
): Promise<LoadedImage> {
  if (bridge === undefined) return { status: "error", message: NO_MEDIA_BRIDGE_MESSAGE }
  try {
    if (bridge.mediaUrl !== undefined) {
      return { status: "ready", src: await bridge.mediaUrl(target) }
    }
    if (target.mime === "video/mp4" || target.mime === "audio/mp4") {
      return { status: "ready", src: URL.createObjectURL(await readStoredFile(target)) }
    }
    const outcome = await bridge.readMedia(target)
    return outcome.ok
      ? {
          status: "ready",
          src: URL.createObjectURL(new Blob([outcome.data], { type: outcome.mime })),
        }
      : { status: "error", message: outcome.refusal.message }
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : String(error) }
  }
}

export async function restoreVersion(
  change: ChangeLote,
  piece: Piece,
  currentId: string,
  version: PieceMediaFile,
): Promise<string | undefined> {
  const index = piece.media.findIndex(({ id }) => id === currentId)
  const outcome = await change({
    kind: "edit",
    pieceId: piece.id,
    revision: piece.revision,
    content: { ...pieceContent(piece), media: withMediaVersion(piece.media, index, version) },
  })
  return outcome.ok ? undefined : outcome.refusal.message
}
