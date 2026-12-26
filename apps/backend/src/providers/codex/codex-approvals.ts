import type {
  ApprovalDecision,
  ApprovalOption,
  ApprovalRequestKind,
  UserQuestion,
} from "@aivora/contracts"

export const APPROVAL_OPTIONS: readonly ApprovalOption[] = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "cancel", label: "Cancel" },
]

export const DECLINE_REASON = "User declined the request."

export const COMMAND_APPROVAL = "item/commandExecution/requestApproval"
export const FILE_CHANGE_APPROVAL = "item/fileChange/requestApproval"
export const PERMISSIONS_APPROVAL = "item/permissions/requestApproval"
export const USER_INPUT_REQUEST = "item/tool/requestUserInput"
export const MCP_ELICITATION = "mcpServer/elicitation/request"

export const APPROVAL_METHODS: ReadonlySet<string> = new Set([
  COMMAND_APPROVAL,
  FILE_CHANGE_APPROVAL,
  PERMISSIONS_APPROVAL,
  MCP_ELICITATION,
])

type Fields = Record<string, unknown>

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

function paths(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : []
}

function permissionPaths(params: Fields): { read: string[]; write: string[] } {
  const permissions = isObject(params.permissions) ? params.permissions : {}
  const fileSystem = isObject(permissions.fileSystem) ? permissions.fileSystem : {}
  return { read: paths(fileSystem.read), write: paths(fileSystem.write) }
}

export function approvalKind(method: string, params: Fields): ApprovalRequestKind {
  switch (method) {
    case FILE_CHANGE_APPROVAL:
      return "file-change"
    case PERMISSIONS_APPROVAL: {
      const { read, write } = permissionPaths(params)
      if (write.length > 0) return "file-change"
      if (read.length > 0) return "file-read"
      return "command"
    }
    case MCP_ELICITATION:
      return "mcp-elicitation"
    default:
      return "command"
  }
}

function commandText(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.filter((part) => typeof part === "string").join(" ")
  return text(value)
}

export function approvalPrompt(method: string, params: Fields): string {
  switch (method) {
    case COMMAND_APPROVAL:
      return commandText(params.command) ?? text(params.reason) ?? "Run a command"
    case FILE_CHANGE_APPROVAL:
      return text(params.reason) ?? "Apply file changes"
    case PERMISSIONS_APPROVAL: {
      const { read, write } = permissionPaths(params)
      const all = [...write, ...read]
      return all.length > 0 ? all.join("\n") : (text(params.reason) ?? "Grant permissions")
    }
    default:
      return text(params.message) ?? text(params.serverName) ?? "Respond to an MCP server request"
  }
}

export function approvalReason(params: Fields): string | null {
  return text(params.reason) ?? null
}

function sessionWide(decision: ApprovalDecision): boolean {
  return decision === "acceptForSession" || decision === "acceptAlways"
}

export function approvalResponse(
  method: string,
  params: Fields,
  decision: ApprovalDecision,
): unknown {
  const accepted = decision === "accept" || sessionWide(decision)
  if (method === PERMISSIONS_APPROVAL) {
    if (!accepted) return { permissions: {}, scope: "turn" }
    return {
      permissions: params.permissions ?? {},
      scope: sessionWide(decision) ? "session" : "turn",
    }
  }
  if (method === MCP_ELICITATION) {
    if (accepted) return { action: "accept", content: {} }
    return { action: decision === "cancel" ? "cancel" : "decline" }
  }
  if (sessionWide(decision)) return { decision: "acceptForSession" }
  return { decision }
}

export function readDecision(response: unknown): ApprovalDecision {
  const decision = isObject(response) ? response.decision : undefined
  switch (decision) {
    case "accept":
    case "acceptForSession":
    case "acceptAlways":
    case "decline":
    case "cancel":
      return decision
    default:
      throw new Error("invalid_response: expected an approval decision")
  }
}

export function toQuestions(params: Fields): UserQuestion[] {
  const questions = Array.isArray(params.questions) ? params.questions : []
  return questions.filter(isObject).map((question, index) => {
    const options = Array.isArray(question.options) ? question.options.filter(isObject) : []
    const id = text(question.id) ?? `question-${index + 1}`
    return {
      id,
      header: text(question.header) ?? `Question ${index + 1}`,
      question: text(question.question) ?? "",
      options: options.flatMap((option) => {
        const label = text(option.label)
        return label === undefined
          ? []
          : [
              {
                label,
                description: typeof option.description === "string" ? option.description : "",
              },
            ]
      }),
      multiSelect: question.multiSelect === true,
      allowCustomAnswer: question.isOther === true,
    }
  })
}

export function answersResponse(questions: readonly UserQuestion[], response: unknown): unknown {
  const answers = isObject(response) && isObject(response.answers) ? response.answers : {}
  const result: Record<string, { answers: string[] }> = {}
  for (const question of questions) {
    const value = answers[question.id]
    const list =
      value === null || value === undefined
        ? []
        : Array.isArray(value)
          ? value.filter((entry): entry is string => typeof entry === "string")
          : [String(value)]
    result[question.id] = { answers: list }
  }
  return { answers: result }
}
