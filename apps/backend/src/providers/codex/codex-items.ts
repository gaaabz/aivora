import type {
  ContextUsage,
  ItemStatus,
  ProviderFailure,
  RunStatus,
  TodoStepStatus,
  TurnItem,
  UsageLimitWindow,
} from "@aivora/contracts"
import { FAILURE_MESSAGE_MAX_LENGTH } from "@aivora/contracts"
import type { ProviderEventBody } from "../adapter.ts"
import { type CodexPatchChange, normalizeFileChange } from "./codex-diff.ts"

type Fields = Record<string, unknown>

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function withoutImages(items: unknown): unknown {
  return Array.isArray(items)
    ? items.filter((item) => !isObject(item) || item.type !== "inputImage")
    : items
}

function resolvedText(accumulated: string, snapshot: string | undefined): string {
  if (snapshot === undefined || snapshot === "") return accumulated
  return accumulated.startsWith(snapshot) ? accumulated : snapshot
}

function tokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined
}

export function codexItemStatus(status: unknown): ItemStatus {
  switch (status) {
    case "completed":
      return "completed"
    case "failed":
      return "failed"
    case "declined":
    case "cancelled":
      return "cancelled"
    case "interrupted":
      return "interrupted"
    default:
      return "running"
  }
}

function stepStatus(status: unknown): TodoStepStatus {
  if (status === "completed") return "completed"
  if (status === "inProgress" || status === "in_progress") return "running"
  return "pending"
}

function commandText(value: unknown): string {
  if (Array.isArray(value)) return value.filter((part) => typeof part === "string").join(" ")
  return str(value)
}

function windowLabel(minutes: unknown): string {
  const value = tokens(minutes)
  if (value === undefined) return "Usage limit"
  if (value >= 10_080) return "Weekly"
  if (value >= 60) return `${Math.round(value / 60)}h`
  return `${value}m`
}

function resetAt(seconds: unknown): string | undefined {
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : undefined
}

export function codexLimits(rateLimits: unknown): UsageLimitWindow[] {
  if (!isObject(rateLimits)) return []
  if (typeof rateLimits.limitId === "string" && rateLimits.limitId !== "codex") return []
  return ["primary", "secondary"].flatMap((key) => {
    const window = rateLimits[key]
    if (!isObject(window)) return []
    const usedPercent = typeof window.usedPercent === "number" ? window.usedPercent : undefined
    const resetsAt = resetAt(window.resetsAt)
    const limit: UsageLimitWindow = {
      label: windowLabel(window.windowDurationMins),
      status: usedPercent !== undefined && usedPercent >= 100 ? "rejected" : "allowed",
      ...(usedPercent === undefined ? {} : { usedPercent }),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    }
    return [limit]
  })
}

export function codexUsage(
  tokenUsage: unknown,
  fallbackMaxTokens?: number,
): ContextUsage | undefined {
  if (!isObject(tokenUsage)) return undefined
  const breakdown = isObject(tokenUsage.last)
    ? tokenUsage.last
    : isObject(tokenUsage.total)
      ? tokenUsage.total
      : undefined
  if (breakdown === undefined) return undefined
  const usage: Record<string, number> = { usedTokens: tokens(breakdown.totalTokens) ?? 0 }
  const fields: [string, unknown][] = [
    ["maxTokens", tokenUsage.modelContextWindow],
    ["inputTokens", breakdown.inputTokens],
    ["cachedInputTokens", breakdown.cachedInputTokens],
    ["outputTokens", breakdown.outputTokens],
    ["reasoningOutputTokens", breakdown.reasoningOutputTokens],
  ]
  for (const [key, value] of fields) {
    const count = tokens(value)
    if (count !== undefined) usage[key] = count
  }
  if (
    usage.maxTokens === undefined &&
    fallbackMaxTokens !== undefined &&
    Number.isInteger(fallbackMaxTokens) &&
    fallbackMaxTokens > 0
  )
    usage.maxTokens = fallbackMaxTokens
  return usage as unknown as ContextUsage
}

export function failureText(message: string): string {
  return message.slice(0, FAILURE_MESSAGE_MAX_LENGTH)
}

interface ReasoningText {
  summary: string
  raw: string
}

export class CodexItemMapper {
  readonly #now: () => string
  readonly #cwd: string
  readonly #items = new Map<string, TurnItem>()
  readonly #reasoning = new Map<string, ReasoningText>()
  #ordinal = 0
  #runId = ""

  constructor(cwd: string, now: () => string = () => new Date().toISOString()) {
    this.#cwd = cwd
    this.#now = now
  }

  get runId(): string {
    return this.#runId
  }

  beginRun(runId: string): ProviderEventBody[] {
    this.#runId = runId
    return [this.#run("running")]
  }

  endRun(status: RunStatus, failure?: ProviderFailure): ProviderEventBody[] {
    const events: ProviderEventBody[] = []
    const terminal: ItemStatus = status === "completed" ? "completed" : "interrupted"
    for (const item of this.#items.values()) {
      if (item.runId !== this.#runId) continue
      if (item.status === "running" || ("streaming" in item && item.streaming)) {
        events.push(
          this.#upsert({
            ...item,
            status: item.status === "running" ? terminal : item.status,
            ...("streaming" in item ? { streaming: false } : {}),
            completedAt: this.#now(),
          } as TurnItem),
        )
      }
    }
    events.push(this.#run(status, failure))
    return events
  }

  base(id: string, status: ItemStatus) {
    const existing = this.#items.get(id)
    const at = this.#now()
    if (existing === undefined) this.#ordinal += 1
    return {
      id,
      runId: existing?.runId ?? this.#runId,
      ordinal: existing?.ordinal ?? this.#ordinal,
      status,
      startedAt: existing?.startedAt ?? at,
      completedAt: status === "running" || status === "waiting" ? null : at,
      updatedAt: at,
    }
  }

  publish(item: TurnItem): ProviderEventBody {
    return this.#upsert(item)
  }

  item(raw: unknown, completed: boolean): ProviderEventBody[] {
    if (!isObject(raw)) return []
    const id = str(raw.id)
    if (id === "") return []
    const status = completed
      ? codexItemStatus(raw.status ?? "completed")
      : codexItemStatus(raw.status)
    const streaming = !completed
    switch (raw.type) {
      case "userMessage":
        return [
          this.#upsert({
            ...this.base(id, "completed"),
            type: "user_message",
            text: this.#userText(raw.content),
            inputIntent: "turn_start",
          }),
        ]
      case "agentMessage": {
        const previous = this.#items.get(id)
        const text = resolvedText(
          previous?.type === "assistant_message" ? previous.text : "",
          typeof raw.text === "string" ? raw.text : undefined,
        )
        return [
          this.#upsert({
            ...this.base(id, completed ? "completed" : "running"),
            type: "assistant_message",
            text,
            streaming,
          }),
        ]
      }
      case "reasoning": {
        const tracked = this.#reasoning.get(id) ?? { summary: "", raw: "" }
        const summary = Array.isArray(raw.summary) ? raw.summary.join("\n\n") : ""
        const content = Array.isArray(raw.content) ? raw.content.join("\n\n") : ""
        if (summary !== "") tracked.summary = summary
        if (content !== "") tracked.raw = content
        this.#reasoning.set(id, tracked)
        return [this.#reasoningItem(id, completed ? "completed" : "running", streaming)]
      }
      case "commandExecution": {
        const previous = this.#items.get(id)
        const accumulated = previous?.type === "command_execution" ? (previous.output ?? "") : ""
        const output = resolvedText(
          accumulated,
          typeof raw.aggregatedOutput === "string" ? raw.aggregatedOutput : undefined,
        )
        const exitCode = typeof raw.exitCode === "number" ? raw.exitCode : undefined
        const failed = raw.status === "failed" || (exitCode !== undefined && exitCode !== 0)
        return [
          this.#upsert({
            ...this.base(id, completed && failed ? "failed" : status),
            type: "command_execution",
            command: commandText(raw.command),
            output,
            ...(exitCode === undefined ? {} : { exitCode }),
            ...(failed ? { outputIndicatesFailure: true } : {}),
          }),
        ]
      }
      case "fileChange": {
        const changes = Array.isArray(raw.changes) ? raw.changes.filter(isObject) : []
        return changes.map((change, index) => {
          const diff = normalizeFileChange(change as unknown as CodexPatchChange, this.#cwd)
          return this.#upsert({
            ...this.base(`${id}:${index}`, status),
            type: "file_change",
            path: diff.path,
            additions: diff.additions,
            deletions: diff.deletions,
            diff: diff.diff,
          })
        })
      }
      case "mcpToolCall":
        return [
          this.#upsert({
            ...this.base(id, status),
            type: "dynamic_tool",
            name: [str(raw.server), str(raw.tool)].filter((part) => part !== "").join("."),
            input: raw.arguments ?? null,
            ...(raw.result !== undefined && raw.result !== null ? { output: raw.result } : {}),
            ...(raw.error !== undefined && raw.error !== null ? { output: raw.error } : {}),
          }),
        ]
      case "dynamicToolCall":
      case "collabAgentToolCall":
        return [
          this.#upsert({
            ...this.base(id, status),
            type: "dynamic_tool",
            name: str(raw.tool) || str(raw.type),
            input: raw.arguments ?? raw.prompt ?? null,
            ...(raw.contentItems !== undefined ? { output: withoutImages(raw.contentItems) } : {}),
          }),
        ]
      case "webSearch":
        return [
          this.#upsert({
            ...this.base(id, status),
            type: "web_search",
            patterns: str(raw.query) === "" ? [] : [str(raw.query)],
            results: [],
          }),
        ]
      case "plan": {
        const previous = this.#items.get(id)
        const markdown = resolvedText(
          previous?.type === "proposed_plan" ? previous.markdown : "",
          typeof raw.text === "string" ? raw.text : undefined,
        )
        return [
          this.#upsert({
            ...this.base(id, completed ? "completed" : "running"),
            type: "proposed_plan",
            markdown,
            streaming,
          }),
        ]
      }
      case "contextCompaction":
        return [this.#upsert({ ...this.base(id, status), type: "compaction", summary: "" })]
      default:
        return []
    }
  }

  delta(kind: "agent" | "command" | "plan", itemId: string, delta: string): ProviderEventBody[] {
    const existing = this.#items.get(itemId)
    const events: ProviderEventBody[] = []
    if (existing === undefined) {
      const type = kind === "agent" ? "agentMessage" : kind === "plan" ? "plan" : "commandExecution"
      events.push(...this.item({ id: itemId, type, status: "inProgress" }, false))
    }
    const current = this.#items.get(itemId)
    if (current === undefined) return events
    if (current.type === "assistant_message") {
      this.#items.set(itemId, { ...current, text: current.text + delta })
    } else if (current.type === "proposed_plan") {
      this.#items.set(itemId, { ...current, markdown: current.markdown + delta })
    } else if (current.type === "command_execution") {
      this.#items.set(itemId, { ...current, output: (current.output ?? "") + delta })
    }
    events.push({ type: "item.delta", itemId, delta })
    return events
  }

  reasoningDelta(
    itemId: string,
    delta: string,
    part: "summary" | "raw" | "break",
  ): ProviderEventBody[] {
    const tracked = this.#reasoning.get(itemId) ?? { summary: "", raw: "" }
    if (part === "break") {
      if (tracked.summary !== "") tracked.summary += "\n\n"
    } else tracked[part] += delta
    this.#reasoning.set(itemId, tracked)
    return [this.#reasoningItem(itemId, "running", true)]
  }

  todo(turnId: string, plan: unknown): ProviderEventBody[] {
    const steps = Array.isArray(plan) ? plan.filter(isObject) : []
    return [
      this.#upsert({
        ...this.base(`plan:${turnId}`, "running"),
        type: "todo_list",
        steps: steps.map((step) => ({ text: str(step.step), status: stepStatus(step.status) })),
      }),
    ]
  }

  #userText(content: unknown): string {
    if (!Array.isArray(content)) return ""
    return content
      .filter(isObject)
      .map((part) => str(part.text))
      .join("")
  }

  #reasoningItem(id: string, status: ItemStatus, streaming: boolean): ProviderEventBody {
    const tracked = this.#reasoning.get(id) ?? { summary: "", raw: "" }
    return this.#upsert({
      ...this.base(id, status),
      type: "reasoning",
      text: tracked.summary !== "" ? tracked.summary : tracked.raw,
      streaming,
    })
  }

  #upsert(item: TurnItem): ProviderEventBody {
    this.#items.set(item.id, item)
    return { type: "item.upserted", item }
  }

  #run(status: RunStatus, failure?: ProviderFailure): ProviderEventBody {
    return {
      type: "run.updated",
      run: {
        id: this.#runId,
        status,
        updatedAt: this.#now(),
        ...(failure === undefined ? {} : { failure }),
      },
    }
  }
}
