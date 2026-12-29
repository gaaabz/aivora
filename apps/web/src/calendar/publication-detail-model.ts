import { lacksMedia, type PieceNetwork } from "@aivora/contracts"

import { approvalLabel } from "@/lotes/piece-approval"

import { type CalendarEvent, shortDate, WEEKDAYS } from "./calendar-model"
import { dateFromKey } from "./today"

export const CAPTION_LIMITS: Readonly<Record<PieceNetwork, number>> = {
  instagram: 2200,
  facebook: 63_206,
  tiktok: 2200,
  linkedin: 3000,
}

export function detailWhen(key: string): string {
  const date = dateFromKey(key)
  return `${WEEKDAYS[date.getDay()]} ${shortDate(date)} ${date.getFullYear()}`
}

export function detailChars({ caption, network }: CalendarEvent): string {
  return `${caption.length} / ${CAPTION_LIMITS[network]}`
}

export function approveLabel({ piece, status, date }: CalendarEvent): string | undefined {
  if (lacksMedia(piece)) return undefined
  if (status === "approved") return date === undefined ? undefined : "Programar"
  const label = approvalLabel(piece)
  return label === undefined || date === undefined ? label : `${label} y programar`
}
