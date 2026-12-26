import type { ItemStatus, TodoStepStatus, TurnItem } from "@aivora/contracts"

export interface ToolItemBase {
  readonly id: string
  readonly runId: string
  readonly ordinal: number
  readonly startedAt: string
  readonly updatedAt: string
}

export interface ToolResult {
  readonly output: string
  readonly isError: boolean
  readonly raw: unknown
  readonly at: string
}

type Fields = Record<string, unknown>

const FILE_CHANGE_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"])
const FILE_SEARCH_TOOLS = new Set(["Read", "Glob", "Grep"])
const WEB_TOOLS = new Set(["WebSearch", "WebFetch"])
const REJECTED =
  /doesn't want to proceed|was rejected|tool use was blocked|blocked by|permission .*denied/i

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {}
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function lines(value: string): string[] {
  return value === "" ? [] : value.split(/\r?\n/)
}

export function countLineChanges(
  before: string,
  after: string,
): { additions: number; deletions: number } {
  const remaining = new Map<string, number>()
  for (const line of lines(before)) remaining.set(line, (remaining.get(line) ?? 0) + 1)
  let additions = 0
  for (const line of lines(after)) {
    const left = remaining.get(line) ?? 0
    if (left > 0) remaining.set(line, left - 1)
    else additions += 1
  }
  let deletions = 0
  for (const left of remaining.values()) deletions += left
  return { additions, deletions }
}

function fileChange(
  name: string,
  input: Fields,
): { path: string; additions: number; deletions: number } {
  const path = text(input.file_path) || text(input.notebook_path)
  if (name === "Write") return { path, additions: lines(text(input.content)).length, deletions: 0 }
  if (name === "NotebookEdit") {
    return { path, additions: lines(text(input.new_source)).length, deletions: 0 }
  }
  const edits = name === "MultiEdit" && Array.isArray(input.edits) ? input.edits : [input]
  let additions = 0
  let deletions = 0
  for (const edit of edits) {
    const change = countLineChanges(text(fields(edit).old_string), text(fields(edit).new_string))
    additions += change.additions
    deletions += change.deletions
  }
  return { path, additions, deletions }
}

function todoStatus(status: unknown): TodoStepStatus {
  if (status === "in_progress") return "running"
  if (status === "completed") return "completed"
  return "pending"
}

export function openToolItem(base: ToolItemBase, name: string, rawInput: unknown): TurnItem {
  const input = fields(rawInput)
  const common = { ...base, status: "running" as const, title: name, completedAt: null }
  if (name === "Bash") return { ...common, type: "command_execution", command: text(input.command) }
  if (FILE_CHANGE_TOOLS.has(name))
    return { ...common, type: "file_change", ...fileChange(name, input) }
  if (FILE_SEARCH_TOOLS.has(name)) {
    const pattern = text(input.pattern) || text(input.file_path) || text(input.path)
    return { ...common, type: "file_search", pattern, results: [] }
  }
  if (WEB_TOOLS.has(name)) {
    const pattern = text(input.query) || text(input.url)
    const results = name === "WebFetch" && text(input.url) ? [{ url: text(input.url) }] : []
    return { ...common, type: "web_search", patterns: pattern ? [pattern] : [], results }
  }
  if (name === "TodoWrite") {
    const todos = Array.isArray(input.todos) ? input.todos : []
    const steps = todos.map((todo) => ({
      text: text(fields(todo).content),
      status: todoStatus(fields(todo).status),
    }))
    return { ...common, type: "todo_list", steps }
  }
  return { ...common, type: "dynamic_tool", name, input: rawInput ?? null }
}

function resultStatus(result: ToolResult): ItemStatus {
  if (!result.isError) return "completed"
  return REJECTED.test(result.output) ? "cancelled" : "failed"
}

export function closeToolItem(item: TurnItem, result: ToolResult): TurnItem {
  const closed = {
    status: resultStatus(result),
    completedAt: result.at,
    updatedAt: result.at,
  }
  switch (item.type) {
    case "command_execution": {
      const exitCode = fields(result.raw).exitCode
      return {
        ...item,
        ...closed,
        output: result.output,
        ...(Number.isInteger(exitCode) ? { exitCode: exitCode as number } : {}),
      }
    }
    case "file_search":
      return item.title === "Read"
        ? { ...item, ...closed, results: item.pattern ? [item.pattern] : [] }
        : { ...item, ...closed, results: lines(result.output) }
    case "dynamic_tool":
      return { ...item, ...closed, output: result.output }
    default:
      return { ...item, ...closed }
  }
}

export function cancelToolItem(item: TurnItem, at: string): TurnItem {
  return { ...item, status: "cancelled", completedAt: at, updatedAt: at }
}
