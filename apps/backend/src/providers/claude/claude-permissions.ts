import type {
  ApprovalDecision,
  ApprovalOption,
  ApprovalRequestKind,
  FullAccessOverride,
  InteractionMode,
  RuntimeMode,
  UserInputAnswers,
  UserQuestion,
  UserQuestionOption,
} from "@aivora/contracts"
import type {
  CanUseTool,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk"
import { askQuestions, type QuestionContext } from "../ask-questions.ts"
import type { RequestItem } from "../request-broker.ts"
import { capturePlan, EXIT_PLAN_MODE_TOOL } from "./claude-plan.ts"
import { CLAUDE_TOOL_SERVER } from "./claude-tool-server.ts"

export interface ClaudePolicy {
  readonly runtimeMode: RuntimeMode
  readonly interactionMode: InteractionMode
}

export interface ClaudePermissionSupport {
  readonly bypass: boolean
  readonly auto: boolean
}

export interface ClaudePermissionModeResult {
  readonly mode: PermissionMode
  readonly allowDangerouslySkipPermissions: boolean
  readonly approvals: boolean
  readonly notice?: string
}

export interface ClaudePermissionContext extends QuestionContext {
  readonly policy: () => ClaudePolicy
  readonly support?: () => ClaudePermissionSupport
  readonly modeCeiling?: () => boolean
}

type CanUseToolOptions = Parameters<CanUseTool>[2]

export const ASK_USER_QUESTION_TOOL = "AskUserQuestion"
export const USER_CANCELLED_MESSAGE = "User cancelled tool execution."
export const USER_DECLINED_MESSAGE = "User declined tool execution."
export const USER_DECLINED_WITH_FEEDBACK = "The user declined this tool call and said:"
export const PLAN_APPROVALS_DISABLED_MESSAGE =
  "This tool requires approval in Plan mode, but approvals are disabled for this thread."
export const SAFETY_CHECK_MESSAGE =
  "Claude Code's safety check blocked this command; the user did not reject it. Do not retry it."

export const APPROVAL_OPTIONS: readonly ApprovalOption[] = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "cancel", label: "Cancel" },
]

const FULL_SUPPORT: ClaudePermissionSupport = { bypass: true, auto: true }
const FILE_CHANGE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"])
const FILE_READ_TOOLS = new Set(["Read", "Glob", "Grep"])
const COMMAND_TOOLS = new Set(["Bash", "Shell", "PowerShell"])
const DANGEROUS_REMOVAL = /(^|[\s;&|(])rm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rRfF]/

export function claudePermissionMode(
  policy: ClaudePolicy,
  support: ClaudePermissionSupport = FULL_SUPPORT,
): ClaudePermissionModeResult {
  const approvals = policy.runtimeMode !== "full-access"
  if (policy.interactionMode === "plan") {
    return { mode: "plan", allowDangerouslySkipPermissions: false, approvals }
  }
  switch (policy.runtimeMode) {
    case "approval-required":
      return { mode: "default", allowDangerouslySkipPermissions: false, approvals }
    case "auto-accept-edits":
      return { mode: "acceptEdits", allowDangerouslySkipPermissions: false, approvals }
    case "auto":
      return { mode: "auto", allowDangerouslySkipPermissions: false, approvals }
    case "full-access": {
      if (support.bypass) {
        return { mode: "bypassPermissions", allowDangerouslySkipPermissions: true, approvals }
      }
      const mode = support.auto ? "auto" : "default"
      return {
        mode,
        allowDangerouslySkipPermissions: false,
        approvals,
        notice: `Full access is not available in this environment; Claude runs in ${mode} permission mode.`,
      }
    }
  }
}

export function approvalRequestKind(toolName: string): ApprovalRequestKind {
  if (COMMAND_TOOLS.has(toolName)) return "command"
  if (FILE_CHANGE_TOOLS.has(toolName)) return "file-change"
  if (FILE_READ_TOOLS.has(toolName)) return "file-read"
  return "permission"
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
}

function sanitize(value: string | undefined): string | null {
  const clean = Array.from(value ?? "")
    .map((char) => (/\s/.test(char) ? " " : char))
    .filter((char) => !isControl(char.charCodeAt(0)))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
  return clean ? clean : null
}

function toolSummary(toolName: string, input: Record<string, unknown>): string {
  const target = text(input.file_path) ?? text(input.path) ?? text(input.url) ?? text(input.pattern)
  return target === undefined ? toolName : `${toolName}: ${target}`
}

function approvalPrompt(
  toolName: string,
  input: Record<string, unknown>,
  options: CanUseToolOptions,
): string {
  return (
    text(input.command) ??
    text(options.title) ??
    text(options.description) ??
    sanitize(options.decisionReason) ??
    toolSummary(toolName, input)
  )
}

function isDangerousRemoval(input: Record<string, unknown>): boolean {
  const command = text(input.command)
  return command !== undefined && DANGEROUS_REMOVAL.test(command)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isApprovalResponse(
  value: unknown,
): value is { decision: ApprovalDecision; feedback?: string } {
  if (!isRecord(value)) return false
  const offered = APPROVAL_OPTIONS.some((option) => option.decision === value.decision)
  return offered && (value.feedback === undefined || typeof value.feedback === "string")
}

function isAivoraTool({ mcpServer, matchedAskRule }: CanUseToolOptions): boolean {
  return (
    mcpServer?.source === "sdk" &&
    mcpServer.name === CLAUDE_TOOL_SERVER &&
    matchedAskRule === undefined
  )
}

export function parseQuestions(input: Record<string, unknown>): UserQuestion[] {
  const raw = Array.isArray(input.questions) ? input.questions : []
  const questions: UserQuestion[] = []
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) return
    const question = text(entry.question)
    if (question === undefined) return
    const options: UserQuestionOption[] = []
    for (const option of Array.isArray(entry.options) ? entry.options : []) {
      if (!isRecord(option)) continue
      const label = text(option.label)
      if (label === undefined) continue
      const preview = text(option.preview)
      options.push({
        label,
        description: typeof option.description === "string" ? option.description : "",
        ...(preview === undefined ? {} : { preview }),
      })
    }
    questions.push({
      id: question,
      header: text(entry.header) ?? `Question ${index + 1}`,
      question,
      options,
      multiSelect: entry.multiSelect === true,
    })
  })
  return questions
}

function flattenAnswers(answers: UserInputAnswers): Record<string, string> {
  const flat: Record<string, string> = {}
  for (const [id, answer] of Object.entries(answers)) {
    flat[id] = typeof answer === "string" ? answer : answer.join(", ")
  }
  return flat
}

export class ClaudePermissions {
  readonly #context: ClaudePermissionContext
  readonly #sessionAllowed = new Set<string>()

  constructor(context: ClaudePermissionContext) {
    this.#context = context
  }

  readonly canUseTool: CanUseTool = (toolName, input, options) =>
    this.#decide(toolName, input, options)

  async #decide(
    toolName: string,
    input: Record<string, unknown>,
    options: CanUseToolOptions,
  ): Promise<PermissionResult> {
    if (toolName === ASK_USER_QUESTION_TOOL) return this.#question(input, options)
    if (toolName === EXIT_PLAN_MODE_TOOL) {
      const { item, result } = capturePlan(
        this.#context.itemBase(`${options.toolUseID}:plan`),
        input,
      )
      this.#context.emit({ type: "item.upserted", item })
      return result
    }
    if (isAivoraTool(options)) return { behavior: "allow", updatedInput: input }
    const policy = this.#context.policy()
    const compiled = claudePermissionMode(policy, this.#context.support?.())
    if (compiled.mode === "plan" && !compiled.approvals) {
      return { behavior: "deny", message: PLAN_APPROVALS_DISABLED_MESSAGE }
    }
    const override = this.#fullAccessOverride(compiled, toolName, options)
    if (
      compiled.mode === "bypassPermissions" &&
      override !== "ask_rule" &&
      COMMAND_TOOLS.has(toolName) &&
      isDangerousRemoval(input)
    ) {
      return { behavior: "deny", message: SAFETY_CHECK_MESSAGE }
    }
    if (!this.#requiresApproval(compiled, policy, toolName, override)) {
      return { behavior: "allow", updatedInput: input }
    }
    return this.#approval(toolName, input, options, override)
  }

  #fullAccessOverride(
    compiled: ClaudePermissionModeResult,
    toolName: string,
    options: CanUseToolOptions,
  ): FullAccessOverride | undefined {
    if (compiled.approvals) return undefined
    if (options.matchedAskRule !== undefined) return "ask_rule"
    if (sanitize(options.decisionReason) !== null && !COMMAND_TOOLS.has(toolName)) {
      return "provider_check"
    }
    return undefined
  }

  #requiresApproval(
    compiled: ClaudePermissionModeResult,
    policy: ClaudePolicy,
    toolName: string,
    override: FullAccessOverride | undefined,
  ): boolean {
    if (this.#sessionAllowed.has(toolName)) return false
    if (!compiled.approvals) return override !== undefined
    if (policy.runtimeMode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(toolName)) return false
    return true
  }

  async #approval(
    toolName: string,
    input: Record<string, unknown>,
    options: CanUseToolOptions,
    override: FullAccessOverride | undefined,
  ): Promise<PermissionResult> {
    const requestId = options.requestId
    const item: RequestItem = {
      ...this.#context.itemBase(requestId),
      status: "waiting",
      type: "approval_request",
      requestId,
      requestKind: approvalRequestKind(toolName),
      prompt: approvalPrompt(toolName, input, options),
      reason: sanitize(options.decisionReason),
      ...(override === undefined ? {} : { fullAccessOverride: override }),
      options: APPROVAL_OPTIONS,
      live: true,
    }
    const pending = this.#context.broker.open({
      threadId: this.#context.threadId,
      provider: "claude",
      item,
      emit: this.#context.emit,
      signal: options.signal,
      validate: isApprovalResponse,
    })
    const outcome = await pending.outcome
    if (outcome.kind !== "resolved" || !isApprovalResponse(outcome.response)) {
      return { behavior: "deny", message: USER_CANCELLED_MESSAGE }
    }
    return this.#translate(toolName, input, options, outcome.response)
  }

  #translate(
    toolName: string,
    input: Record<string, unknown>,
    options: CanUseToolOptions,
    response: { decision: ApprovalDecision; feedback?: string },
  ): PermissionResult {
    switch (response.decision) {
      case "accept":
        return { behavior: "allow", updatedInput: input, decisionClassification: "user_temporary" }
      case "acceptForSession":
      case "acceptAlways": {
        this.#sessionAllowed.add(toolName)
        return {
          behavior: "allow",
          updatedInput: input,
          updatedPermissions: this.#sessionPermissions(toolName, options.suggestions),
          decisionClassification: "user_permanent",
        }
      }
      case "decline": {
        const feedback = response.feedback?.trim()
        return {
          behavior: "deny",
          message: feedback ? `${USER_DECLINED_WITH_FEEDBACK}\n${feedback}` : USER_DECLINED_MESSAGE,
          decisionClassification: "user_reject",
        }
      }
      case "cancel":
        return {
          behavior: "deny",
          message: USER_CANCELLED_MESSAGE,
          interrupt: true,
          decisionClassification: "user_reject",
        }
    }
  }

  #sessionPermissions(
    toolName: string,
    suggestions: readonly PermissionUpdate[] | undefined,
  ): PermissionUpdate[] {
    const ceiling = this.#context.modeCeiling?.() === true
    const session = (suggestions ?? []).filter(
      (update) => update.destination === "session" && !(ceiling && update.type === "setMode"),
    )
    if (session.length > 0) return session
    return [{ type: "addRules", rules: [{ toolName }], behavior: "allow", destination: "session" }]
  }

  async #question(
    input: Record<string, unknown>,
    options: CanUseToolOptions,
  ): Promise<PermissionResult> {
    const answers = await askQuestions(
      this.#context,
      options.requestId,
      parseQuestions(input),
      options.signal,
    )
    if (answers === null) return { behavior: "deny", message: USER_CANCELLED_MESSAGE }
    return { behavior: "allow", updatedInput: { ...input, answers: flattenAnswers(answers) } }
  }
}
