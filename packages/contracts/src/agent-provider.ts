import type { BrowserRequest } from "./browser-surface.ts"
import { isAccentColor } from "./client.ts"
import { type MediaTarget, parseMediaTarget } from "./media.ts"
import { type PromptReference, parsePromptReferences } from "./prompt-reference.ts"
import { SOCIAL_NETWORKS } from "./social-post.ts"
import { type InstallRequest, SUITE_PARTS } from "./video.ts"

export const ASK_PERSON_TOOL = "ask_person"

export type ProviderId = "claude" | "codex" | "acp"

export type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access"

export type InteractionMode = "default" | "plan"

export interface ModelOptionValue {
  readonly id: string
  readonly value: string | boolean
}

export interface ModelSelection {
  readonly provider: ProviderId
  readonly instanceId?: string
  readonly model: string
  readonly options: readonly ModelOptionValue[]
}

export interface ModelOptionChoice {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly isDefault?: boolean
}

export interface SelectModelOptionDescriptor {
  readonly type: "select"
  readonly id: string
  readonly label: string
  readonly options: readonly ModelOptionChoice[]
  readonly currentValue?: string
  readonly promptInjectedValues?: readonly string[]
}

export interface BooleanModelOptionDescriptor {
  readonly type: "boolean"
  readonly id: string
  readonly label: string
  readonly currentValue?: boolean
}

export type ModelOptionDescriptor = SelectModelOptionDescriptor | BooleanModelOptionDescriptor

export interface ProviderModel {
  readonly slug: string
  readonly name: string
  readonly optionDescriptors: readonly ModelOptionDescriptor[]
  readonly shortName?: string
  readonly aliases?: readonly string[]
  readonly badge?: "new"
  readonly isDefault?: boolean
  readonly isLegacy?: boolean
  readonly isCustom?: boolean
  readonly contextWindowTokens?: number
}

export type ProviderHealth = "ready" | "warning" | "error" | "disabled"

export type ProviderAuthStatus = "authenticated" | "unauthenticated" | "unknown"

export type ProviderCompatibility =
  | { readonly status: "supported" | "graceful" | "unsupported"; readonly message?: string }
  | { readonly status: "broken"; readonly message: string }

export interface ModelUpdateRequired {
  readonly slug: string
  readonly name: string
  readonly minVersion: string
}

export interface ProviderStatus {
  readonly id: ProviderId
  readonly instanceId: string
  readonly accentColor?: string
  readonly continuationKey: string
  readonly displayName: string
  readonly enabled: boolean
  readonly installed: boolean
  readonly version: string | null
  readonly status: ProviderHealth
  readonly auth: ProviderAuthStatus
  readonly message?: string
  readonly compatibility?: ProviderCompatibility
  readonly models: readonly ProviderModel[]
  readonly modelsRetained?: boolean
  readonly modelsUpdateRequired?: readonly ModelUpdateRequired[]
  readonly modelCatalogUpdatedAt?: string
  readonly supportedRuntimeModes: readonly RuntimeMode[]
  readonly reportsContextWindow: boolean
  readonly supportsProviderSwitching?: boolean
  readonly checkedAt: string
  readonly usage?: ProviderUsage
}

export interface ProviderUsage {
  readonly limits: readonly UsageLimitWindow[]
  readonly checkedAt: string
}

export type RunStatus =
  | "preparing"
  | "queued"
  | "starting"
  | "running"
  | "waiting"
  | "completed"
  | "interrupted"
  | "failed"
  | "cancelled"

export type ItemStatus =
  | "idle"
  | "pending"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"

export type FailureClass =
  | "usage_limit"
  | "provider_error"
  | "transport_error"
  | "permission_error"
  | "validation_error"
  | "unknown"

export interface ProviderFailure {
  readonly class: FailureClass
  readonly message: string
  readonly code?: string
  readonly retryable?: boolean
  readonly resetAt?: string
}

export interface RetryInfo {
  readonly attempt: number
  readonly maxAttempts?: number
  readonly retryDelayMs?: number
}

export interface ProviderRun {
  readonly id: string
  readonly status: RunStatus
  readonly updatedAt: string
  readonly providerId?: ProviderId
  readonly instanceId?: string
  readonly failure?: ProviderFailure
}

export interface TurnItemBase {
  readonly id: string
  readonly runId: string
  readonly ordinal: number
  readonly status: ItemStatus
  readonly title?: string
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly updatedAt: string
}

export type UserInputIntent = "turn_start" | "queued_turn" | "steer" | "promoted_queued_to_steer"

export interface ModelSwitch {
  readonly previous: ModelSelection
  readonly next: ModelSelection
}

export const SESSION_ATTACHMENTS_PATH = "/session/attachments"

export interface UserMessageAttachment {
  readonly id?: string
  readonly name: string
  readonly mimeType: string
}

export interface UserMessageItem extends TurnItemBase {
  readonly type: "user_message"
  readonly text: string
  readonly inputIntent: UserInputIntent
  readonly attachments?: readonly UserMessageAttachment[]
  readonly references?: readonly PromptReference[]
  readonly modelSwitch?: ModelSwitch
}

export interface AssistantMessageItem extends TurnItemBase {
  readonly type: "assistant_message"
  readonly text: string
  readonly streaming: boolean
}

export interface ReasoningItem extends TurnItemBase {
  readonly type: "reasoning"
  readonly text: string
  readonly streaming: boolean
}

export interface CommandExecutionItem extends TurnItemBase {
  readonly type: "command_execution"
  readonly command: string
  readonly output?: string
  readonly exitCode?: number
  readonly outputIndicatesFailure?: boolean
}

export interface FileChangeItem extends TurnItemBase {
  readonly type: "file_change"
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly diff?: string
}

export interface FileSearchItem extends TurnItemBase {
  readonly type: "file_search"
  readonly pattern: string
  readonly results: readonly string[]
}

export interface WebSearchResult {
  readonly url: string
  readonly title?: string
}

export interface WebSearchItem extends TurnItemBase {
  readonly type: "web_search"
  readonly patterns: readonly string[]
  readonly results: readonly WebSearchResult[]
}

export interface DynamicToolItem extends TurnItemBase {
  readonly type: "dynamic_tool"
  readonly name: string
  readonly input: unknown
  readonly output?: unknown
}

export type TodoStepStatus = "pending" | "running" | "completed"

export interface TodoStep {
  readonly text: string
  readonly status: TodoStepStatus
}

export interface TodoListItem extends TurnItemBase {
  readonly type: "todo_list"
  readonly steps: readonly TodoStep[]
}

export interface ProposedPlanItem extends TurnItemBase {
  readonly type: "proposed_plan"
  readonly markdown: string
  readonly streaming: boolean
}

export type ApprovalDecision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel"

export type ApprovalRequestKind =
  | "command"
  | "file-read"
  | "file-change"
  | "permission"
  | "mcp-elicitation"

export type FullAccessOverride = "ask_rule" | "provider_check"

export interface ApprovalOption {
  readonly decision: ApprovalDecision
  readonly label: string
  readonly warning?: string
}

export interface ApprovalRequestItem extends TurnItemBase {
  readonly type: "approval_request"
  readonly requestId: string
  readonly requestKind: ApprovalRequestKind
  readonly prompt: string
  readonly reason: string | null
  readonly fullAccessOverride?: FullAccessOverride
  readonly options: readonly ApprovalOption[]
  readonly live: boolean
}

export interface UserQuestionOption {
  readonly label: string
  readonly description: string
  readonly value?: string
  readonly preview?: string
  readonly image?: MediaTarget
  readonly color?: string
}

export interface UserQuestion {
  readonly id: string
  readonly header: string
  readonly question: string
  readonly options: readonly UserQuestionOption[]
  readonly multiSelect?: boolean
  readonly allowCustomAnswer?: boolean
  readonly initialAnswer?: string
  readonly required?: boolean
  readonly browser?: BrowserRequest
  readonly install?: InstallRequest
}

export type UserInputAnswers = Readonly<Record<string, string | readonly string[]>>

export interface UserInputRequestItem extends TurnItemBase {
  readonly type: "user_input_request"
  readonly requestId: string
  readonly questions: readonly UserQuestion[]
  readonly answers?: UserInputAnswers
}

export interface CompactionItem extends TurnItemBase {
  readonly type: "compaction"
  readonly summary: string
  readonly tokensBefore?: number
  readonly tokensAfter?: number
}

export interface RunInterruptRequestItem extends TurnItemBase {
  readonly type: "run_interrupt_request"
  readonly message: string
  readonly unresponsiveAt?: string
}

export interface RunInterruptResultItem extends TurnItemBase {
  readonly type: "run_interrupt_result"
}

export type SystemNoticeLevel = "info" | "warning" | "error"

export interface SystemNoticeItem extends TurnItemBase {
  readonly type: "system_notice"
  readonly message: string
  readonly level: SystemNoticeLevel
}

export interface ErrorItem extends TurnItemBase {
  readonly type: "error"
  readonly failure: ProviderFailure
  readonly retry?: RetryInfo
}

export type HandoffStrategy = "delta_since_target_last_seen" | "full_thread_summary"

export interface HandoffItem extends TurnItemBase {
  readonly type: "handoff"
  readonly contextHandoffId: string
  readonly fromProviderIds: readonly ProviderId[]
  readonly toProviderId: ProviderId
  readonly fromModelSelections?: readonly ModelSelection[]
  readonly toModel?: ModelSelection
  readonly strategy: HandoffStrategy
  readonly summary?: string
}

export type TurnItem =
  | UserMessageItem
  | AssistantMessageItem
  | ReasoningItem
  | CommandExecutionItem
  | FileChangeItem
  | FileSearchItem
  | WebSearchItem
  | DynamicToolItem
  | TodoListItem
  | ProposedPlanItem
  | ApprovalRequestItem
  | UserInputRequestItem
  | CompactionItem
  | RunInterruptRequestItem
  | RunInterruptResultItem
  | SystemNoticeItem
  | ErrorItem
  | HandoffItem

export type TurnItemType = TurnItem["type"]

export interface UsageCost {
  readonly amount: number
  readonly currency: string
}

export interface ContextUsage {
  readonly usedTokens: number
  readonly maxTokens?: number
  readonly inputTokens?: number
  readonly cachedInputTokens?: number
  readonly outputTokens?: number
  readonly reasoningOutputTokens?: number
  readonly autoCompactThreshold?: number
  readonly cost?: UsageCost
}

export type UsageLimitStatus = "allowed" | "allowed_warning" | "rejected"

export interface UsageLimitWindow {
  readonly label: string
  readonly usedPercent?: number
  readonly resetsAt?: string
  readonly status: UsageLimitStatus
}

export type RequestResolution = "resolved" | "expired" | "cancelled"

export interface ProviderStatusEvent {
  readonly seq: number
  readonly type: "provider.status"
  readonly provider: ProviderStatus
}

export interface RunUpdatedEvent {
  readonly seq: number
  readonly type: "run.updated"
  readonly run: ProviderRun
}

export interface ItemUpsertedEvent {
  readonly seq: number
  readonly type: "item.upserted"
  readonly item: TurnItem
}

export interface ItemDeltaEvent {
  readonly seq: number
  readonly type: "item.delta"
  readonly itemId: string
  readonly delta: string
}

export interface RequestResolvedEvent {
  readonly seq: number
  readonly type: "request.resolved"
  readonly requestId: string
  readonly resolution: RequestResolution
}

export interface UsageUpdatedEvent {
  readonly seq: number
  readonly type: "usage.updated"
  readonly usage: ContextUsage
}

export interface LimitsUpdatedEvent {
  readonly seq: number
  readonly type: "limits.updated"
  readonly limits: readonly UsageLimitWindow[]
}

export type ProviderEvent =
  | ProviderStatusEvent
  | RunUpdatedEvent
  | ItemUpsertedEvent
  | ItemDeltaEvent
  | RequestResolvedEvent
  | UsageUpdatedEvent
  | LimitsUpdatedEvent

export type ProviderEventType = ProviderEvent["type"]

export type ParsedProviderEvent =
  | { readonly kind: "event"; readonly event: ProviderEvent }
  | {
      readonly kind: "ignored"
      readonly reason: "unknown_item_type"
      readonly seq: number
      readonly itemType: string
    }

export type ProviderEventParseErrorCode =
  | "not_an_object"
  | "invalid_seq"
  | "unknown_event_type"
  | "invalid_field"

export class ProviderEventParseError extends Error {
  readonly code: ProviderEventParseErrorCode
  readonly path: string

  constructor(code: ProviderEventParseErrorCode, path: string, message: string) {
    super(message)
    this.name = "ProviderEventParseError"
    this.code = code
    this.path = path
  }
}

export type FailureCopyKey = `failure.${FailureClass}`

export const FAILURE_MESSAGE_MAX_LENGTH = 4096

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set<RunStatus>([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
])

const TERMINAL_ITEM_STATUSES: ReadonlySet<string> = new Set<ItemStatus>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
])

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status)
}

export function isTerminalItemStatus(status: ItemStatus): boolean {
  return TERMINAL_ITEM_STATUSES.has(status)
}

export function describeFailure(failure: ProviderFailure): FailureCopyKey {
  return `failure.${failure.class}`
}

export function applyItemDelta(
  items: readonly TurnItem[],
  event: ItemDeltaEvent,
): readonly TurnItem[] {
  const index = items.findIndex((item) => item.id === event.itemId)
  const target = items[index]
  if (target === undefined) return items
  let next: TurnItem
  switch (target.type) {
    case "assistant_message":
    case "reasoning":
      next = { ...target, text: target.text + event.delta }
      break
    case "proposed_plan":
      next = { ...target, markdown: target.markdown + event.delta }
      break
    case "command_execution":
      next = { ...target, output: (target.output ?? "") + event.delta }
      break
    default:
      return items
  }
  return items.map((item, position) => (position === index ? next : item))
}

type Fields = Record<string, unknown>

const RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const
const PROVIDER_IDS = ["claude", "codex", "acp"] as const
const RUN_STATUSES = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
] as const
const ITEM_STATUSES = [
  "idle",
  "pending",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
] as const
const FAILURE_CLASSES = [
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
  "unknown",
] as const
const APPROVAL_DECISIONS = [
  "accept",
  "acceptForSession",
  "acceptAlways",
  "decline",
  "cancel",
] as const

function join(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`
}

function fail(path: string, message: string): never {
  throw new ProviderEventParseError("invalid_field", path, `${path}: ${message}`)
}

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function object(value: unknown, path: string): Fields {
  if (!isObject(value)) fail(path, "expected an object")
  return value
}

function string(fields: Fields, key: string, path: string): string {
  const value = fields[key]
  if (typeof value !== "string") fail(join(path, key), "expected a string")
  return value
}

function nullableString(fields: Fields, key: string, path: string): void {
  if (fields[key] !== null) string(fields, key, path)
}

function boolean(fields: Fields, key: string, path: string): void {
  if (typeof fields[key] !== "boolean") fail(join(path, key), "expected a boolean")
}

function count(fields: Fields, key: string, path: string): void {
  const value = fields[key]
  if (!Number.isInteger(value) || (value as number) < 0) {
    fail(join(path, key), "expected a non-negative integer")
  }
}

function finite(fields: Fields, key: string, path: string): void {
  if (!Number.isFinite(fields[key])) fail(join(path, key), "expected a number")
}

function oneOf(fields: Fields, key: string, path: string, allowed: readonly string[]): void {
  const value = fields[key]
  if (typeof value !== "string" || !allowed.includes(value)) {
    fail(join(path, key), `expected one of ${allowed.join(", ")}`)
  }
}

function optional(
  fields: Fields,
  key: string,
  path: string,
  check: (fields: Fields, key: string, path: string) => void,
): void {
  if (fields[key] !== undefined) check(fields, key, path)
}

function list(
  fields: Fields,
  key: string,
  path: string,
  each: (value: unknown, at: string) => void,
) {
  const value = fields[key]
  if (!Array.isArray(value)) fail(join(path, key), "expected an array")
  value.forEach((entry, index) => {
    each(entry, `${join(path, key)}[${index}]`)
  })
}

function strings(fields: Fields, key: string, path: string): void {
  list(fields, key, path, (value, at) => {
    if (typeof value !== "string") fail(at, "expected a string")
  })
}

function nested(
  fields: Fields,
  key: string,
  path: string,
  check: (value: Fields, at: string) => void,
) {
  const at = join(path, key)
  check(object(fields[key], at), at)
}

function checkSelection(selection: Fields, path: string): void {
  oneOf(selection, "provider", path, PROVIDER_IDS)
  optional(selection, "instanceId", path, string)
  string(selection, "model", path)
  list(selection, "options", path, (value, at) => {
    const option = object(value, at)
    string(option, "id", at)
    const optionValue = option.value
    if (typeof optionValue !== "string" && typeof optionValue !== "boolean") {
      fail(join(at, "value"), "expected a string or a boolean")
    }
  })
}

function checkFailure(failure: Fields, path: string): void {
  oneOf(failure, "class", path, FAILURE_CLASSES)
  const message = string(failure, "message", path)
  if (message.length > FAILURE_MESSAGE_MAX_LENGTH) {
    fail(join(path, "message"), `longer than ${FAILURE_MESSAGE_MAX_LENGTH} characters`)
  }
  optional(failure, "code", path, string)
  optional(failure, "retryable", path, boolean)
  optional(failure, "resetAt", path, string)
}

function checkDescriptor(descriptor: Fields, path: string): void {
  string(descriptor, "id", path)
  string(descriptor, "label", path)
  if (descriptor.type === "boolean") {
    optional(descriptor, "currentValue", path, boolean)
    return
  }
  if (descriptor.type !== "select") fail(join(path, "type"), "expected select or boolean")
  list(descriptor, "options", path, (value, at) => {
    const choice = object(value, at)
    string(choice, "id", at)
    string(choice, "label", at)
    optional(choice, "description", at, string)
    optional(choice, "isDefault", at, boolean)
  })
  optional(descriptor, "currentValue", path, string)
  optional(descriptor, "promptInjectedValues", path, strings)
}

function checkProviderStatus(status: Fields, path: string): void {
  oneOf(status, "id", path, PROVIDER_IDS)
  optional(status, "instanceId", path, string)
  optional(status, "accentColor", path, string)
  optional(status, "continuationKey", path, string)
  string(status, "displayName", path)
  boolean(status, "enabled", path)
  boolean(status, "installed", path)
  nullableString(status, "version", path)
  oneOf(status, "status", path, ["ready", "warning", "error", "disabled"])
  oneOf(status, "auth", path, ["authenticated", "unauthenticated", "unknown"])
  optional(status, "message", path, string)
  if (status.compatibility !== undefined) {
    nested(status, "compatibility", path, (compatibility, at) => {
      oneOf(compatibility, "status", at, ["supported", "graceful", "unsupported", "broken"])
      if (compatibility.status === "broken") string(compatibility, "message", at)
      else optional(compatibility, "message", at, string)
    })
  }
  list(status, "models", path, (value, at) => {
    const model = object(value, at)
    string(model, "slug", at)
    string(model, "name", at)
    list(model, "optionDescriptors", at, (entry, entryAt) => {
      checkDescriptor(object(entry, entryAt), entryAt)
    })
    optional(model, "shortName", at, string)
    optional(model, "aliases", at, strings)
    optional(model, "badge", at, (fields, key, fieldPath) => oneOf(fields, key, fieldPath, ["new"]))
    optional(model, "isDefault", at, boolean)
    optional(model, "isLegacy", at, boolean)
    optional(model, "isCustom", at, boolean)
    optional(model, "contextWindowTokens", at, count)
  })
  optional(status, "modelsRetained", path, boolean)
  optional(status, "modelCatalogUpdatedAt", path, string)
  optional(status, "modelsUpdateRequired", path, (fields, key, fieldPath) => {
    list(fields, key, fieldPath, (value, at) => {
      const update = object(value, at)
      string(update, "slug", at)
      string(update, "name", at)
      string(update, "minVersion", at)
    })
  })
  list(status, "supportedRuntimeModes", path, (value, at) => {
    if (typeof value !== "string" || !(RUNTIME_MODES as readonly string[]).includes(value)) {
      fail(at, `expected one of ${RUNTIME_MODES.join(", ")}`)
    }
  })
  boolean(status, "reportsContextWindow", path)
  optional(status, "supportsProviderSwitching", path, boolean)
  string(status, "checkedAt", path)
}

function checkQuestion(question: Fields, path: string): void {
  string(question, "id", path)
  string(question, "header", path)
  string(question, "question", path)
  list(question, "options", path, (value, at) => {
    const option = object(value, at)
    string(option, "label", at)
    string(option, "description", at)
    optional(option, "value", at, string)
    optional(option, "preview", at, string)
    if (option.image !== undefined && parseMediaTarget(option.image) === undefined) {
      fail(join(at, "image"), "expected a stored image")
    }
    if (option.color !== undefined && !isAccentColor(option.color)) {
      fail(join(at, "color"), "expected #RRGGBB")
    }
  })
  optional(question, "multiSelect", path, boolean)
  optional(question, "allowCustomAnswer", path, boolean)
  optional(question, "initialAnswer", path, string)
  optional(question, "required", path, boolean)
  if (question.browser !== undefined) {
    nested(question, "browser", path, (request, at) => {
      oneOf(request, "need", at, ["show", "permission", "sign_in", "captcha"])
      string(request, "clientId", at)
      oneOf(request, "network", at, SOCIAL_NETWORKS)
    })
  }
  if (question.install !== undefined) {
    nested(question, "install", path, (request, at) => oneOf(request, "part", at, SUITE_PARTS))
  }
}

function checkAnswers(fields: Fields, key: string, path: string): void {
  const answers = object(fields[key], join(path, key))
  for (const [id, answer] of Object.entries(answers)) {
    const at = join(join(path, key), id)
    if (typeof answer === "string") continue
    if (!Array.isArray(answer) || answer.some((entry) => typeof entry !== "string")) {
      fail(at, "expected a string or a list of strings")
    }
  }
}

const ITEM_CHECKS: Record<TurnItemType, (item: Fields, path: string) => void> = {
  user_message(item, path) {
    string(item, "text", path)
    oneOf(item, "inputIntent", path, [
      "turn_start",
      "queued_turn",
      "steer",
      "promoted_queued_to_steer",
    ])
    optional(item, "attachments", path, (fields, key, at) => {
      list(fields, key, at, (value, entryAt) => {
        const attachment = object(value, entryAt)
        string(attachment, "name", entryAt)
        string(attachment, "mimeType", entryAt)
        optional(attachment, "id", entryAt, string)
      })
    })
    if (parsePromptReferences(item.references) === undefined) {
      fail(join(path, "references"), "expected a list of references")
    }
    if (item.modelSwitch !== undefined) {
      nested(item, "modelSwitch", path, (modelSwitch, at) => {
        nested(modelSwitch, "previous", at, checkSelection)
        nested(modelSwitch, "next", at, checkSelection)
      })
    }
  },
  assistant_message(item, path) {
    string(item, "text", path)
    boolean(item, "streaming", path)
  },
  reasoning(item, path) {
    string(item, "text", path)
    boolean(item, "streaming", path)
  },
  command_execution(item, path) {
    string(item, "command", path)
    optional(item, "output", path, string)
    optional(item, "exitCode", path, (fields, key, at) => {
      if (!Number.isInteger(fields[key])) fail(join(at, key), "expected an integer")
    })
    optional(item, "outputIndicatesFailure", path, boolean)
  },
  file_change(item, path) {
    string(item, "path", path)
    count(item, "additions", path)
    count(item, "deletions", path)
    optional(item, "diff", path, string)
  },
  file_search(item, path) {
    string(item, "pattern", path)
    strings(item, "results", path)
  },
  web_search(item, path) {
    strings(item, "patterns", path)
    list(item, "results", path, (value, at) => {
      const result = object(value, at)
      string(result, "url", at)
      optional(result, "title", at, string)
    })
  },
  dynamic_tool(item, path) {
    string(item, "name", path)
    if (!("input" in item)) fail(join(path, "input"), "expected a value")
  },
  todo_list(item, path) {
    list(item, "steps", path, (value, at) => {
      const step = object(value, at)
      string(step, "text", at)
      oneOf(step, "status", at, ["pending", "running", "completed"])
    })
  },
  proposed_plan(item, path) {
    string(item, "markdown", path)
    boolean(item, "streaming", path)
  },
  approval_request(item, path) {
    string(item, "requestId", path)
    oneOf(item, "requestKind", path, [
      "command",
      "file-read",
      "file-change",
      "permission",
      "mcp-elicitation",
    ])
    string(item, "prompt", path)
    nullableString(item, "reason", path)
    optional(item, "fullAccessOverride", path, (fields, key, at) =>
      oneOf(fields, key, at, ["ask_rule", "provider_check"]),
    )
    list(item, "options", path, (value, at) => {
      const option = object(value, at)
      oneOf(option, "decision", at, APPROVAL_DECISIONS)
      string(option, "label", at)
      optional(option, "warning", at, string)
    })
    boolean(item, "live", path)
  },
  user_input_request(item, path) {
    string(item, "requestId", path)
    list(item, "questions", path, (value, at) => {
      checkQuestion(object(value, at), at)
    })
    optional(item, "answers", path, checkAnswers)
  },
  compaction(item, path) {
    string(item, "summary", path)
    optional(item, "tokensBefore", path, count)
    optional(item, "tokensAfter", path, count)
  },
  run_interrupt_request(item, path) {
    string(item, "message", path)
    optional(item, "unresponsiveAt", path, string)
  },
  run_interrupt_result() {},
  system_notice(item, path) {
    string(item, "message", path)
    oneOf(item, "level", path, ["info", "warning", "error"])
  },
  handoff(item, path) {
    string(item, "contextHandoffId", path)
    list(item, "fromProviderIds", path, (value, at) => {
      if (typeof value !== "string" || !(PROVIDER_IDS as readonly string[]).includes(value)) {
        fail(at, `expected one of ${PROVIDER_IDS.join(", ")}`)
      }
    })
    oneOf(item, "toProviderId", path, PROVIDER_IDS)
    optional(item, "fromModelSelections", path, (fields, key, at) => {
      list(fields, key, at, (value, entryAt) => checkSelection(object(value, entryAt), entryAt))
    })
    optional(item, "toModel", path, (fields, key, at) => nested(fields, key, at, checkSelection))
    oneOf(item, "strategy", path, ["delta_since_target_last_seen", "full_thread_summary"])
    optional(item, "summary", path, string)
  },
  error(item, path) {
    nested(item, "failure", path, checkFailure)
    if (item.retry !== undefined) {
      nested(item, "retry", path, (retry, at) => {
        count(retry, "attempt", at)
        optional(retry, "maxAttempts", at, count)
        optional(retry, "retryDelayMs", at, count)
      })
    }
  },
}

function checkItemBase(item: Fields, path: string): void {
  string(item, "id", path)
  string(item, "runId", path)
  count(item, "ordinal", path)
  oneOf(item, "status", path, ITEM_STATUSES)
  optional(item, "title", path, string)
  nullableString(item, "startedAt", path)
  nullableString(item, "completedAt", path)
  string(item, "updatedAt", path)
}

function checkUsage(usage: Fields, path: string): void {
  count(usage, "usedTokens", path)
  for (const key of [
    "maxTokens",
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
    "reasoningOutputTokens",
    "autoCompactThreshold",
  ]) {
    optional(usage, key, path, count)
  }
  if (usage.cost !== undefined) {
    nested(usage, "cost", path, (cost, at) => {
      finite(cost, "amount", at)
      string(cost, "currency", at)
    })
  }
}

function checkLimit(limit: Fields, path: string): void {
  string(limit, "label", path)
  optional(limit, "usedPercent", path, finite)
  optional(limit, "resetsAt", path, string)
  oneOf(limit, "status", path, ["allowed", "allowed_warning", "rejected"])
}

export function parseProviderEvent(input: unknown): ParsedProviderEvent {
  if (!isObject(input)) {
    throw new ProviderEventParseError("not_an_object", "", "expected an event object")
  }
  const seq = input.seq
  if (!Number.isInteger(seq) || (seq as number) < 0) {
    throw new ProviderEventParseError("invalid_seq", "seq", "seq must be a non-negative integer")
  }
  const path = ""
  switch (input.type) {
    case "provider.status":
      nested(input, "provider", path, checkProviderStatus)
      break
    case "run.updated":
      nested(input, "run", path, (run, at) => {
        string(run, "id", at)
        oneOf(run, "status", at, RUN_STATUSES)
        string(run, "updatedAt", at)
        if (run.providerId !== undefined) oneOf(run, "providerId", at, PROVIDER_IDS)
        if (run.instanceId !== undefined) string(run, "instanceId", at)
        if (run.failure !== undefined) nested(run, "failure", at, checkFailure)
      })
      break
    case "item.upserted": {
      const item = object(input.item, "item")
      const itemType = item.type
      if (typeof itemType !== "string") fail("item.type", "expected a string")
      const check = Object.hasOwn(ITEM_CHECKS, itemType)
        ? ITEM_CHECKS[itemType as TurnItemType]
        : undefined
      if (check === undefined) {
        return { kind: "ignored", reason: "unknown_item_type", seq: seq as number, itemType }
      }
      checkItemBase(item, "item")
      check(item, "item")
      break
    }
    case "item.delta":
      string(input, "itemId", path)
      string(input, "delta", path)
      break
    case "request.resolved":
      string(input, "requestId", path)
      oneOf(input, "resolution", path, ["resolved", "expired", "cancelled"])
      break
    case "usage.updated":
      nested(input, "usage", path, checkUsage)
      break
    case "limits.updated":
      list(input, "limits", path, (value, at) => {
        checkLimit(object(value, at), at)
      })
      break
    default:
      throw new ProviderEventParseError(
        "unknown_event_type",
        "type",
        `unknown event type: ${String(input.type)}`,
      )
  }
  return { kind: "event", event: input as unknown as ProviderEvent }
}
