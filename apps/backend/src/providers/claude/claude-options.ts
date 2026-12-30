import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { ModelSelection } from "@aivora/contracts"
import type {
  EffortLevel,
  McpSdkServerConfigWithInstance,
  Options,
  Settings,
} from "@anthropic-ai/claude-agent-sdk"
import { resolveBinary } from "../probe-cli.ts"
import { withoutUserEngram } from "./claude-memory.ts"

export interface ClaudeCatalogEntry {
  readonly slug: string
  readonly aliases?: readonly string[]
}

export type ClaudeSessionTarget = { readonly sessionId: string } | { readonly resume: string }

export interface ClaudeOptionsInput {
  readonly selection: ModelSelection
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: ClaudeSessionTarget
  readonly executable?: string
  readonly extraArgs?: Record<string, string | null>
  readonly catalog?: readonly ClaudeCatalogEntry[]
  readonly instructions?: string
  readonly toolServer?: McpSdkServerConfigWithInstance
  readonly ownMemory?: boolean
}

export const CLAUDE_CONTEXT_WINDOW = 1_000_000

const ULTRATHINK_PREFIX = "Ultrathink: "

const EFFORT_LEVELS: readonly string[] = ["low", "medium", "high", "xhigh", "max"]

export function selectionOption(
  selection: ModelSelection,
  id: string,
): string | boolean | undefined {
  return selection.options.find((option) => option.id === id)?.value
}

export function resolveClaudeModel(
  slug: string,
  catalog: readonly ClaudeCatalogEntry[] = [],
): string {
  const bare = slug.replace(/\[[^\]]*\]$/, "").trim()
  const entry = catalog.find(
    (candidate) => candidate.slug === bare || candidate.aliases?.includes(bare) === true,
  )
  return entry?.slug ?? bare
}

function compileEffort(selection: ModelSelection): EffortLevel | undefined {
  const effort = selectionOption(selection, "effort")
  if (effort === "ultracode") return "xhigh"
  if (typeof effort === "string" && EFFORT_LEVELS.includes(effort)) return effort as EffortLevel
  return undefined
}

function compileSettings(selection: ModelSelection, thinking: boolean): Settings {
  const settings: Settings = {}
  const fastMode = selectionOption(selection, "fastMode")
  if (typeof fastMode === "boolean") settings.fastMode = fastMode
  const alwaysThinking = selectionOption(selection, "thinking")
  if (typeof alwaysThinking === "boolean") settings.alwaysThinkingEnabled = alwaysThinking
  const ultracode = selectionOption(selection, "ultracode")
  if (typeof ultracode === "boolean") settings.ultracode = ultracode
  else if (selectionOption(selection, "effort") === "ultracode") settings.ultracode = true
  if (thinking) settings.showThinkingSummaries = true
  return settings
}

function appendedPrompt(input: ClaudeOptionsInput): string {
  const text = input.extraArgs?.["append-system-prompt"]
  const file = input.extraArgs?.["append-system-prompt-file"]
  return [
    ...(typeof text === "string" ? [text] : []),
    ...(typeof file === "string" ? [readFileSync(resolve(input.cwd, file), "utf8")] : []),
    ...(input.instructions === undefined ? [] : [input.instructions]),
  ].join("\n\n")
}

export function compileClaudeOptions(input: ClaudeOptionsInput): Options {
  const { selection } = input
  const thinking = selectionOption(selection, "thinking") !== false
  const settings = compileSettings(selection, thinking)
  const options: Options = {
    cwd: input.cwd,
    model: resolveClaudeModel(selection.model, input.catalog),
    includePartialMessages: true,
    permissionMode: "default",
    settings,
  }
  if (input.toolServer !== undefined) {
    options.mcpServers = { [input.toolServer.name]: input.toolServer }
    settings.permissions = { allow: [`mcp__${input.toolServer.name}`] }
  }
  if (input.ownMemory === true) Object.assign(settings, withoutUserEngram(input.env))
  if (input.executable) options.pathToClaudeCodeExecutable = input.executable
  if (input.extraArgs !== undefined && Object.keys(input.extraArgs).length > 0) {
    options.extraArgs = input.extraArgs
  }
  const append = appendedPrompt(input)
  options.systemPrompt = {
    type: "preset",
    preset: "claude_code",
    ...(append === "" ? {} : { append }),
    snapshot: false,
  }
  options.env = { ...input.env }
  const effort = compileEffort(selection)
  if (effort !== undefined) options.effort = effort
  if (thinking) options.thinking = { type: "adaptive", display: "summarized" }
  if ("resume" in input.session) options.resume = input.session.resume
  else options.sessionId = input.session.sessionId
  return options
}

export function parseClaudeLaunchArgs(launchArgs: readonly string[]): {
  readonly extra: Record<string, string | null>
  readonly error?: string
} {
  const extra: Record<string, string | null> = {}
  let error: string | undefined
  for (let index = 0; index < launchArgs.length; index += 1) {
    const token = launchArgs[index] as string
    if (!token.startsWith("-")) {
      error ??= "a launch argument does not directly follow a flag"
      continue
    }
    const name = token.replace(/^-+/, "")
    const equals = name.indexOf("=")
    const flag = equals > 0 ? name.slice(0, equals) : name
    if (flag in extra) error ??= `the launch flag ${flag} is repeated`
    if (equals > 0) {
      extra[flag] = name.slice(equals + 1)
      continue
    }
    const next = launchArgs[index + 1]
    if (next !== undefined && !next.startsWith("-")) {
      extra[flag] = next
      index += 1
    } else {
      extra[flag] = null
    }
  }
  return error === undefined ? { extra } : { extra, error }
}

export function claudeExtraArgs(launchArgs: readonly string[]): Record<string, string | null> {
  return parseClaudeLaunchArgs(launchArgs).extra
}

export function claudeExecutable(
  command: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const resolved = resolveBinary(command, env, platform)
  if (resolved === undefined) return /[\\/]/.test(command) ? command : undefined
  return platform !== "win32" || /\.(exe|com|[cm]?js)$/i.test(resolved) ? resolved : undefined
}

export function claudePromptText(selection: ModelSelection, text: string): string {
  if (selectionOption(selection, "effort") !== "ultrathink" || text.startsWith("/")) return text
  return text.startsWith(ULTRATHINK_PREFIX) ? text : `${ULTRATHINK_PREFIX}${text}`
}
