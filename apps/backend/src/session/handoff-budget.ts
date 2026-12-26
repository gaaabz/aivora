import {
  coverageFooter,
  coverageHeader,
  type HistoricalMessage,
  renderMessage,
} from "./handoff-history.ts"

export const DEFAULT_TOKEN_CAP = 16_000
export const MIN_TOKEN_CAP = 1_024
export const MAX_TOKEN_CAP = 64_000
export const DEFAULT_WINDOW_TOKENS = 128_000
export const IMAGE_ATTACHMENT_BYTES = 8_192
export const OTHER_ATTACHMENT_BYTES = 4_096

export class HandoffBudgetError extends Error {
  constructor() {
    super(
      "La petición deja muy poco contexto para un traspaso entre proveedores. Acórtala o usa un modelo con más contexto; la petición actual no se ha truncado.",
    )
    this.name = "HandoffBudgetError"
  }
}

export interface AttachmentInfo {
  readonly kind: "image" | "other"
}

export interface BudgetInput {
  readonly env?: Record<string, string | undefined>
  readonly catalogWindowTokens?: number
  readonly reportedMaxTokens?: number
  readonly autoCompactThreshold?: number
  readonly nativeUsedTokens?: number
  readonly deliveredHistoryBytes?: number
  readonly currentText: string
  readonly attachments?: readonly AttachmentInfo[]
}

export interface Budget {
  readonly tokenCap: number
  readonly byteCap: number
  readonly windowTokens: number
  readonly availableBytes: number
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

export function tokenCapFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.AIVORA_CONTEXT_HANDOFF_TOKEN_CAP?.trim()
  if (raw === undefined || raw === "" || !/^-?\d+$/.test(raw)) return DEFAULT_TOKEN_CAP
  const value = Number(raw)
  if (!Number.isFinite(value)) return DEFAULT_TOKEN_CAP
  return Math.min(MAX_TOKEN_CAP, Math.max(MIN_TOKEN_CAP, value))
}

function positive(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined
}

export function contextWindow(input: BudgetInput): number {
  const candidates = [
    positive(input.catalogWindowTokens),
    positive(input.reportedMaxTokens),
    positive(input.autoCompactThreshold),
  ].filter((value): value is number => value !== undefined)
  return candidates.length === 0 ? DEFAULT_WINDOW_TOKENS : Math.min(...candidates)
}

export function currentMessageBytes(input: BudgetInput): number {
  let bytes = utf8Bytes(JSON.stringify(input.currentText))
  for (const attachment of input.attachments ?? []) {
    bytes += attachment.kind === "image" ? IMAGE_ATTACHMENT_BYTES : OTHER_ATTACHMENT_BYTES
  }
  return bytes
}

export function handoffBudget(input: BudgetInput): Budget {
  const tokenCap = tokenCapFromEnv(input.env ?? process.env)
  const byteCap = Math.min(64_000, tokenCap * 4)
  const windowTokens = contextWindow(input)
  const nativeUsed =
    positive(input.nativeUsedTokens) ??
    (input.deliveredHistoryBytes === undefined ? 0 : Math.ceil(input.deliveredHistoryBytes / 4))
  const reserve = Math.min(
    Math.max(16_000, Math.floor(windowTokens / 4)),
    Math.floor(windowTokens / 2),
  )
  const room = windowTokens - nativeUsed - currentMessageBytes(input) - reserve
  return {
    tokenCap,
    byteCap,
    windowTokens,
    availableBytes: Math.max(0, Math.min(byteCap, room)),
  }
}

export function responseItem(message: HistoricalMessage, rendered: string): unknown {
  return {
    type: "message",
    role: message.role,
    content: [
      {
        type: message.role === "user" ? "input_text" : "output_text",
        text: rendered,
      },
    ],
  }
}

export function messageCost(message: HistoricalMessage, threadId: string): number {
  const rendered = renderMessage(message, threadId)
  const asItem = utf8Bytes(JSON.stringify(responseItem(message, rendered)))
  return Math.max(asItem, utf8Bytes(rendered))
}

export interface Selection {
  readonly selected: readonly HistoricalMessage[]
  readonly omittedIds: readonly string[]
  readonly availableBytes: number
}

export function selectHistory(input: {
  readonly messages: readonly HistoricalMessage[]
  readonly threadId: string
  readonly fromOrdinal: number
  readonly toOrdinal: number
  readonly budget: Budget
}): Selection {
  const messages = input.messages
  const first = messages[0]?.itemId
  const last = messages[messages.length - 1]?.itemId
  const header = coverageHeader({
    threadId: input.threadId,
    fromOrdinal: input.fromOrdinal,
    toOrdinal: input.toOrdinal,
    ...(first === undefined ? {} : { firstItemId: first }),
    ...(last === undefined ? {} : { lastItemId: last }),
  })
  const worstFooter = coverageFooter({
    selectedCount: messages.length,
    omittedIds: messages.map((message) => message.itemId),
  })
  const reserveBytes = utf8Bytes(`${header}\n\n${worstFooter}`)
  if (input.budget.availableBytes < reserveBytes) throw new HandoffBudgetError()
  const room = input.budget.availableBytes - reserveBytes
  const costs = new Map(
    messages.map((message) => [message.itemId, messageCost(message, input.threadId)]),
  )
  const lastUser = [...messages].reverse().find((message) => message.role === "user")
  const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant")
  const firstUser = messages.find((message) => message.role === "user")
  const priority: HistoricalMessage[] = []
  for (const candidate of [lastUser, lastAssistant, firstUser]) {
    if (candidate !== undefined && !priority.includes(candidate)) priority.push(candidate)
  }
  const chosen = new Set<string>()
  let spent = 0
  const tryTake = (message: HistoricalMessage): void => {
    if (chosen.has(message.itemId)) return
    const cost = costs.get(message.itemId) ?? 0
    if (spent + cost > room) return
    chosen.add(message.itemId)
    spent += cost
  }
  for (const message of priority) tryTake(message)
  for (const message of [...messages].reverse()) tryTake(message)
  const selected = messages.filter((message) => chosen.has(message.itemId))
  const omittedIds = messages
    .filter((message) => !chosen.has(message.itemId))
    .map((message) => message.itemId)
  return { selected, omittedIds, availableBytes: input.budget.availableBytes }
}
