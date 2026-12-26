import { approvedPartsOf, lacksMedia, type Piece, pendingParts } from "@aivora/contracts"

function mediaName({ media }: Piece): "gráfica" | "vídeo" {
  return media[0]?.type === "video" ? "vídeo" : "gráfica"
}

function awaitsApproval({ status }: Piece): boolean {
  return status === "draft" || status === "failed"
}

export function approvalLabel(piece: Piece): string | undefined {
  if (!awaitsApproval(piece)) return undefined
  const pending = pendingParts(piece)
  if (lacksMedia(piece)) return pending.includes("text") ? "Aprobar texto" : undefined
  const approved = approvedPartsOf(piece)
  if (approved.length === 0) return "Aprobar"
  if (pending.length > 0) {
    return pending.includes("text") ? "Aprobar texto" : `Aprobar ${mediaName(piece)}`
  }
  return piece.status === "draft" && piece.schedule !== undefined && approved.includes("media")
    ? "Aprobar fecha"
    : "Confirmar"
}

export function approvedLabel(piece: Piece): string | undefined {
  if (!awaitsApproval(piece)) return undefined
  const approved = approvedPartsOf(piece)
  const names = [
    ...(approved.includes("text") ? ["Texto aprobado"] : []),
    ...(approved.includes("media") && piece.media.length > 0
      ? [mediaName(piece) === "vídeo" ? "Vídeo aprobado" : "Gráfica aprobada"]
      : []),
  ]
  return names.length === 0 ? undefined : names.join(" · ")
}
