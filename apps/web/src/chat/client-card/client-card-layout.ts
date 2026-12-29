export const CLIENT_CARD_WIDTH = 280
export const CLIENT_CARD_GAP = 12
const CLEARANCE = 32
const CHAT_PADDING = 24
const MIN_CHAT_WIDTH = 640
const MIN_CARD_HEIGHT = 160

export type ClientCardDensity = "full" | "compact" | "essential"

export interface ContentHeights {
  readonly full: number
  readonly compact: number
}

export interface ChatSpace {
  readonly width: number
  readonly height: number
  readonly chatWidth: number
}

export interface ClientCardPlacement {
  readonly height: number
  readonly chatInsetEnd: number
}

export function clientCardDensity(height: number, content: ContentHeights): ClientCardDensity {
  if (content.full === 0 || content.full <= height) return "full"
  if (content.compact === 0 || content.compact <= height) return "compact"
  return "essential"
}

export function clientCardPlacement({
  width,
  height,
  chatWidth,
}: ChatSpace): ClientCardPlacement | null {
  const laneRight = width - CLIENT_CARD_WIDTH - CLIENT_CARD_GAP - CLEARANCE
  const cardHeight = height - CLIENT_CARD_GAP * 2
  if (laneRight - CHAT_PADDING < MIN_CHAT_WIDTH || cardHeight < MIN_CARD_HEIGHT) return null
  const chat = Math.min(chatWidth - CHAT_PADDING * 2, laneRight - CHAT_PADDING)
  const left = Math.max(CHAT_PADDING, Math.min((width - chat) / 2, laneRight - chat))
  return { height: cardHeight, chatInsetEnd: Math.max(0, width - left * 2 - chat) }
}
