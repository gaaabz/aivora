import { isCommandName, type MentionCommand } from "@aivora/contracts"
import type { ClaudeDeps } from "../providers/claude/claude-adapter.ts"
import { claudeExecutable, claudeExtraArgs } from "../providers/claude/claude-options.ts"
import { readClaudeCommands } from "../providers/claude/claude-probe.ts"
import { readCodexSkills } from "../providers/codex/codex-probe.ts"
import type { ProviderSettingsStore } from "../providers/settings-store.ts"

const TIMEOUT_MS = 20_000
const KEPT_MS = 5 * 60_000
const DESCRIPTION_LENGTH = 300

const HANDLED_BY_AIVORA: ReadonlySet<string> = new Set([
  "clear",
  "config",
  "effort",
  "exit",
  "fast",
  "login",
  "logout",
  "model",
  "new",
  "plan",
  "quit",
  "reset",
  "resume",
])

export type ProviderCommands = (instanceId: string) => Promise<readonly MentionCommand[]>

export interface ProviderCommandsOptions {
  readonly settings: Pick<ProviderSettingsStore, "instance" | "runtime">
  readonly cwd: string
  readonly claude?: ClaudeDeps
}

export function offeredCommands(commands: readonly MentionCommand[]): readonly MentionCommand[] {
  const byName = new Map<string, MentionCommand>()
  for (const { name, description } of commands) {
    if (!isCommandName(name) || HANDLED_BY_AIVORA.has(name) || byName.has(name)) continue
    byName.set(name, {
      name,
      description: description.replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_LENGTH),
    })
  }
  return [...byName.values()]
}

export function createProviderCommands({
  settings,
  cwd,
  claude = {},
}: ProviderCommandsOptions): ProviderCommands {
  const kept = new Map<
    string,
    { readonly until: number; readonly found: Promise<readonly MentionCommand[]> }
  >()

  const read = async (instanceId: string): Promise<readonly MentionCommand[]> => {
    const driver = settings.instance(instanceId)?.driver
    const { enabled, command, launchArgs, env } = settings.runtime(instanceId)
    if (!enabled) return []
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    if (driver === "claude") {
      const executable = claudeExecutable(command, env)
      return readClaudeCommands(
        {
          ...claude,
          env,
          extraArgs: claudeExtraArgs(launchArgs),
          signal,
          ...(executable === undefined ? {} : { executable }),
        },
        cwd,
      )
    }
    return driver === "codex"
      ? readCodexSkills({ env, binaryPath: command, launchArgs, signal }, cwd)
      : []
  }

  return (instanceId) => {
    const known = kept.get(instanceId)
    if (known !== undefined && known.until > Date.now()) return known.found
    const found = read(instanceId).then(offeredCommands)
    kept.set(instanceId, { until: Date.now() + KEPT_MS, found })
    found.catch(() => {
      if (kept.get(instanceId)?.found === found) kept.delete(instanceId)
    })
    return found
  }
}
