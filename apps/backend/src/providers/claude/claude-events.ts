import { randomUUID } from "node:crypto"
import {
  type ContextUsage,
  FAILURE_MESSAGE_MAX_LENGTH,
  type ProviderFailure,
  type TurnItem,
  type UsageLimitStatus,
} from "@aivora/contracts"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { ProviderEventBody } from "../adapter.ts"
import { CLAUDE_CONTEXT_WINDOW } from "./claude-options.ts"
import { cancelToolItem, closeToolItem, openToolItem } from "./claude-tools.ts"

type Fields = Record<string, unknown>

type TextKind = "text" | "thinking"

interface LimitState {
  readonly label: string
  readonly resetAt?: string
}

const WINDOW_LABELS: Readonly<Record<string, string>> = {
  five_hour: "5-hour",
  seven_day: "7-day",
  seven_day_opus: "7-day Opus",
  seven_day_sonnet: "7-day Sonnet",
  seven_day_overage_included: "7-day with overage",
  overage: "Overage",
}

export const SESSION_NOT_FOUND = "session_not_found"
const SESSION_NOT_FOUND_TEXT = "No conversation found with session ID"
const DIAGNOSTIC_PREFIX = "[ede_diagnostic]"
const SYNTHETIC_MODEL = "<synthetic>"

const MIN_RESET_SECONDS = 1_000_000_000
const MAX_RESET_SECONDS = 4_102_444_800

const SECRET_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [
    /\b(api[_-]?key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
    "$1$2[redacted]",
  ],
]

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {}
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function resolvedText(accumulated: string, snapshot: string | undefined): string {
  if (snapshot === undefined || snapshot === "") return accumulated
  return accumulated.startsWith(snapshot) ? accumulated : snapshot
}

export function redactSecrets(text: string): string {
  let clean = text
  for (const [pattern, replacement] of SECRET_PATTERNS) clean = clean.replace(pattern, replacement)
  return clean
}

export function sanitizeFailureMessage(message: string): string {
  return redactSecrets(message).slice(0, FAILURE_MESSAGE_MAX_LENGTH)
}

export function resetAtFromSeconds(seconds: unknown): string | undefined {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return undefined
  if (seconds < MIN_RESET_SECONDS || seconds > MAX_RESET_SECONDS) return undefined
  return new Date(seconds * 1000).toISOString()
}

export function limitWindowLabel(type: unknown): string {
  return WINDOW_LABELS[str(type)] ?? "Usage limit"
}

function usageTotal(usage: Fields): number {
  return (
    count(usage.input_tokens) +
    count(usage.cache_read_input_tokens) +
    count(usage.cache_creation_input_tokens) +
    count(usage.output_tokens)
  )
}

export function sessionNotFound(detail: string): ProviderFailure | undefined {
  if (!detail.includes(SESSION_NOT_FOUND_TEXT)) return undefined
  return {
    class: "provider_error",
    code: SESSION_NOT_FOUND,
    message:
      "Claude ya no encuentra esta conversación en este equipo. Envía el mensaje otra vez: seguirá en una sesión nueva con el historial que guarda Aivora.",
    retryable: true,
  }
}

function echoedPrompts(message: Fields): readonly unknown[] {
  if (Array.isArray(message.user_message_uuids)) return message.user_message_uuids
  return message.user_message_uuid === undefined ? [] : [message.user_message_uuid]
}

function startsTurn(message: Fields): boolean {
  if (message.type === "stream_event") return fields(message.event).type === "message_start"
  return message.type === "assistant" && fields(message.message).model !== SYNTHETIC_MODEL
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => (fields(block).type === "text" ? str(fields(block).text) : ""))
    .filter((part) => part !== "")
    .join("\n")
}

export class ClaudeEventMapper {
  readonly #now: () => string
  readonly #contextWindowTokens: number | undefined
  #runId: string | undefined
  #promptId: string | undefined
  #background = false
  #interrupted = false
  #echoes = false
  #ordinal = 0
  #messageId = ""
  #counters: Record<TextKind, number> = { text: 0, thinking: 0 }
  readonly #blocks = new Map<number, string>()
  readonly #items = new Map<string, TurnItem>()
  readonly #openTools = new Set<string>()
  #lastRequest: Fields = {}
  #lastLimitKey = ""
  #limit: LimitState | undefined
  #assistantError = ""

  constructor(now: () => string = () => new Date().toISOString(), contextWindowTokens?: number) {
    this.#now = now
    this.#contextWindowTokens =
      contextWindowTokens !== undefined && contextWindowTokens > 0 ? contextWindowTokens : undefined
  }

  get activeRun(): string | undefined {
    return this.#background ? undefined : this.#runId
  }

  beginRun(runId: string, promptId?: string): ProviderEventBody[] {
    if (!this.#background) this.#reset()
    this.#background = false
    this.#runId = runId
    this.#promptId = promptId
    return [{ type: "run.updated", run: { id: runId, status: "running", updatedAt: this.#now() } }]
  }

  interruptRun(): void {
    this.#interrupted = this.activeRun !== undefined
  }

  #reset(): void {
    this.#ordinal = 0
    this.#items.clear()
    this.#openTools.clear()
    this.#assistantError = ""
    this.#interrupted = false
  }

  map(message: SDKMessage): ProviderEventBody[] {
    const fieldsOf = fields(message)
    const subagent = typeof fieldsOf.parent_tool_use_id === "string"
    if (echoedPrompts(fieldsOf).length > 0) this.#echoes = true
    if (this.#runId === undefined) {
      if (subagent || !startsTurn(fieldsOf)) return []
      this.#reset()
      this.#runId = randomUUID()
      this.#background = true
    }
    if (subagent && fieldsOf.type === "stream_event") return []
    if (subagent && fieldsOf.type === "assistant") return this.#toolUses(fieldsOf)
    switch (fieldsOf.type) {
      case "stream_event":
        return this.#stream(fields(fieldsOf.event))
      case "assistant":
        return this.#assistant(fieldsOf)
      case "user":
        return this.#toolResults(fieldsOf)
      case "rate_limit_event":
        return this.#rateLimit(fields(fieldsOf.rate_limit_info))
      case "result":
        return this.#result(fieldsOf)
      case "system":
        if (fieldsOf.subtype === "compact_boundary") return [this.#compaction(fieldsOf)]
        return fieldsOf.subtype === "api_retry" ? this.#retryNotice(fieldsOf) : []
      default:
        return []
    }
  }

  failRun(failure: ProviderFailure): ProviderEventBody[] {
    if (this.#runId === undefined) return []
    if (this.#interrupted) return this.#endRun("interrupted")
    const error = this.#upsert(this.#errorItem(failure, this.#now()))
    return [...this.#endRun("failed", failure, [error])]
  }

  #endRun(
    status: "completed" | "interrupted" | "failed",
    failure?: ProviderFailure,
    last: readonly ProviderEventBody[] = [],
  ): ProviderEventBody[] {
    const id = this.#runId
    if (id === undefined) return []
    const at = this.#now()
    const events = [...this.#closeOpenItems(at), ...last]
    if (!this.#background) {
      events.push({
        type: "run.updated",
        run: { id, status, updatedAt: at, ...(failure === undefined ? {} : { failure }) },
      })
    }
    this.#runId = undefined
    this.#promptId = undefined
    this.#background = false
    this.#interrupted = false
    return events
  }

  #retryNotice(message: Fields): ProviderEventBody[] {
    const status = count(message.error_status)
    const cause = status === 0 ? "sin respuesta del servidor" : `error ${status}`
    const at = this.#now()
    return [
      this.#upsert({
        ...this.#nextBase(`${this.#runId ?? "run"}:api-retry`, at),
        completedAt: at,
        status: "completed",
        type: "system_notice",
        message: `Claude no pudo responder (${cause}). Reintento ${count(message.attempt)} de ${count(message.max_retries)}.`,
        level: "warning",
      }),
    ]
  }

  #compaction(message: Fields): ProviderEventBody {
    const at = this.#now()
    return this.#upsert({
      ...this.#nextBase(`compaction:${str(message.uuid) || randomUUID()}`, at),
      completedAt: at,
      status: "completed",
      type: "compaction",
      summary: "",
    })
  }

  itemBase(id: string) {
    return { ...this.#nextBase(id, this.#now()), completedAt: null }
  }

  #nextBase(id: string, at: string) {
    this.#ordinal += 1
    return { id, runId: this.#runId ?? "", ordinal: this.#ordinal, startedAt: at, updatedAt: at }
  }

  #upsert(item: TurnItem): ProviderEventBody {
    this.#items.set(item.id, item)
    return { type: "item.upserted", item }
  }

  #textItemId(kind: TextKind): string {
    const id = `${this.#messageId}:${kind}:${this.#counters[kind]}`
    this.#counters[kind] += 1
    return id
  }

  #beginMessage(id: string): void {
    if (id === this.#messageId) return
    this.#messageId = id
    this.#counters = { text: 0, thinking: 0 }
    this.#blocks.clear()
  }

  #openText(kind: TextKind, id: string, text: string, streaming: boolean): ProviderEventBody {
    const at = this.#now()
    const type = kind === "text" ? "assistant_message" : "reasoning"
    return this.#upsert({
      ...this.#nextBase(id, at),
      type,
      text,
      streaming,
      status: streaming ? "running" : "completed",
      completedAt: streaming ? null : at,
    })
  }

  #closeText(id: string, finalText?: string): ProviderEventBody[] {
    const item = this.#items.get(id)
    if (item === undefined || (item.type !== "assistant_message" && item.type !== "reasoning")) {
      return []
    }
    if (!item.streaming) return []
    const at = this.#now()
    return [
      this.#upsert({
        ...item,
        text: resolvedText(item.text, finalText),
        streaming: false,
        status: "completed",
        completedAt: at,
        updatedAt: at,
      }),
    ]
  }

  #usage(usage: Fields, fromResult?: Fields): ProviderEventBody {
    const source = fromResult ?? usage
    const context: ContextUsage = {
      usedTokens: usageTotal(usage),
      maxTokens: this.#contextWindowTokens ?? CLAUDE_CONTEXT_WINDOW,
      inputTokens: count(source.input_tokens),
      cachedInputTokens:
        count(source.cache_read_input_tokens) + count(source.cache_creation_input_tokens),
      outputTokens: count(source.output_tokens),
    }
    return { type: "usage.updated", usage: context }
  }

  #stream(event: Fields): ProviderEventBody[] {
    switch (event.type) {
      case "message_start": {
        const message = fields(event.message)
        this.#beginMessage(str(message.id))
        this.#lastRequest = { ...fields(message.usage) }
        return [this.#usage(this.#lastRequest)]
      }
      case "message_delta": {
        const usage = fields(event.usage)
        if (usage.output_tokens !== undefined) this.#lastRequest.output_tokens = usage.output_tokens
        return []
      }
      case "content_block_start": {
        const block = fields(event.content_block)
        if (block.type !== "text" && block.type !== "thinking") return []
        const id = this.#textItemId(block.type)
        this.#blocks.set(count(event.index), id)
        const initial = block.type === "text" ? str(block.text) : str(block.thinking)
        return [this.#openText(block.type, id, initial, true)]
      }
      case "content_block_delta": {
        const id = this.#blocks.get(count(event.index))
        const item = id === undefined ? undefined : this.#items.get(id)
        if (
          item === undefined ||
          (item.type !== "assistant_message" && item.type !== "reasoning")
        ) {
          return []
        }
        const delta = fields(event.delta)
        const piece = delta.type === "thinking_delta" ? str(delta.thinking) : str(delta.text)
        if (piece === "") return []
        this.#items.set(item.id, { ...item, text: item.text + piece })
        return [{ type: "item.delta", itemId: item.id, delta: piece }]
      }
      case "content_block_stop": {
        const id = this.#blocks.get(count(event.index))
        return id === undefined ? [] : this.#closeText(id)
      }
      default:
        return []
    }
  }

  #assistant(message: Fields): ProviderEventBody[] {
    const body = fields(message.message)
    if (typeof message.error === "string") this.#assistantError = message.error
    const streamed = str(body.id) === this.#messageId && this.#blocks.size > 0
    if (!streamed) this.#beginMessage(str(body.id))
    const counters: Record<TextKind, number> = { text: 0, thinking: 0 }
    const events: ProviderEventBody[] = []
    const content = Array.isArray(body.content) ? body.content : []
    for (const raw of content) {
      const block = fields(raw)
      if (block.type === "text" || block.type === "thinking") {
        const id = streamed
          ? `${this.#messageId}:${block.type}:${counters[block.type]}`
          : this.#textItemId(block.type)
        counters[block.type] += 1
        const text = block.type === "text" ? str(block.text) : str(block.thinking)
        if (this.#items.has(id)) events.push(...this.#closeText(id, text))
        else events.push(this.#openText(block.type, id, text, false))
      } else {
        events.push(...this.#toolUse(block))
      }
    }
    return events
  }

  #toolUses(message: Fields): ProviderEventBody[] {
    const { content } = fields(message.message)
    return Array.isArray(content) ? content.flatMap((raw) => this.#toolUse(fields(raw))) : []
  }

  #toolUse(block: Fields): ProviderEventBody[] {
    const id = str(block.id)
    if (block.type !== "tool_use" || id === "" || this.#items.has(id)) return []
    this.#openTools.add(id)
    const base = this.#nextBase(id, this.#now())
    return [this.#upsert(openToolItem(base, str(block.name), block.input))]
  }

  #toolResults(message: Fields): ProviderEventBody[] {
    const content = fields(message.message).content
    if (!Array.isArray(content)) return []
    const events: ProviderEventBody[] = []
    for (const raw of content) {
      const block = fields(raw)
      if (block.type !== "tool_result") continue
      const id = str(block.tool_use_id)
      const item = this.#items.get(id)
      if (item === undefined || !this.#openTools.delete(id)) continue
      const output = toolResultText(block.content)
      events.push(
        this.#upsert(
          closeToolItem(item, {
            output,
            isError: block.is_error === true,
            raw: message.tool_use_result,
            at: this.#now(),
          }),
        ),
      )
    }
    return events
  }

  #rateLimit(info: Fields): ProviderEventBody[] {
    const key = JSON.stringify(info)
    if (key === this.#lastLimitKey) return []
    this.#lastLimitKey = key
    const status: UsageLimitStatus =
      info.status === "rejected" || info.status === "allowed_warning" ? info.status : "allowed"
    const label = limitWindowLabel(info.rateLimitType)
    const resetAt = resetAtFromSeconds(info.resetsAt)
    this.#limit = status === "rejected" ? { label, ...(resetAt ? { resetAt } : {}) } : undefined
    const utilization = info.utilization
    return [
      {
        type: "limits.updated",
        limits: [
          {
            label,
            status,
            ...(resetAt ? { resetsAt: resetAt } : {}),
            ...(typeof utilization === "number" && Number.isFinite(utilization)
              ? { usedPercent: utilization * 100 }
              : {}),
          },
        ],
      },
    ]
  }

  #answersAnotherPrompt(result: Fields): boolean {
    if (this.#background || this.#promptId === undefined) return false
    const prompts = echoedPrompts(result)
    if (prompts.length > 0) return !prompts.includes(this.#promptId)
    const { kind } = fields(result.origin)
    return this.#echoes && kind !== undefined && kind !== "human"
  }

  #result(result: Fields): ProviderEventBody[] {
    if (this.#answersAnotherPrompt(result)) return []
    const usage = fields(result.usage)
    const lastRequest = usageTotal(this.#lastRequest) > 0 ? this.#lastRequest : usage
    const events: ProviderEventBody[] = [this.#usage(lastRequest, usage)]
    const aborted =
      result.terminal_reason === "aborted_streaming" || result.terminal_reason === "aborted_tools"
    const failed = result.is_error === true || result.subtype !== "success"
    if (aborted) events.push(...this.#endRun("interrupted"))
    else if (failed) events.push(...this.failRun(this.#resultFailure(result)))
    else events.push(...this.#endRun("completed"))
    return events
  }

  #resultFailure(result: Fields): ProviderFailure {
    const errors = (Array.isArray(result.errors) ? result.errors : [])
      .map(str)
      .filter((error) => !error.startsWith(DIAGNOSTIC_PREFIX))
      .join("\n")
    const detail =
      errors ||
      str(result.result) ||
      "Claude se detuvo sin indicar la causa. Envía el mensaje otra vez."
    const missing = sessionNotFound(detail)
    if (missing !== undefined) return missing
    if (this.#assistantError === "authentication_failed") {
      return {
        class: "provider_error",
        code: this.#assistantError,
        message: sanitizeFailureMessage(
          `Claude no tiene una sesión válida: iníciala en Ajustes › Proveedores y envía el mensaje otra vez. (${detail})`,
        ),
      }
    }
    const rateLimited =
      this.#limit !== undefined ||
      this.#assistantError === "rate_limit" ||
      /\b429\b|rate[ _-]?limit/i.test(detail)
    if (!rateLimited) {
      return { class: "provider_error", message: sanitizeFailureMessage(detail) }
    }
    const label = this.#limit?.label ?? "Usage limit"
    return {
      class: "usage_limit",
      message: sanitizeFailureMessage(`Claude usage limit reached (${label})`),
      code: "rate_limit",
      retryable: false,
      ...(this.#limit?.resetAt ? { resetAt: this.#limit.resetAt } : {}),
    }
  }

  #closeOpenItems(at: string): ProviderEventBody[] {
    const events: ProviderEventBody[] = []
    for (const item of this.#items.values()) {
      if ((item.type === "assistant_message" || item.type === "reasoning") && item.streaming) {
        events.push(...this.#closeText(item.id))
      }
    }
    for (const id of this.#openTools) {
      const item = this.#items.get(id)
      if (item !== undefined) events.push(this.#upsert(cancelToolItem(item, at)))
    }
    this.#openTools.clear()
    return events
  }

  #errorItem(failure: ProviderFailure, at: string): TurnItem {
    return {
      ...this.#nextBase(`${this.#runId ?? "run"}:error`, at),
      type: "error",
      status: "failed",
      completedAt: at,
      failure,
    }
  }
}
