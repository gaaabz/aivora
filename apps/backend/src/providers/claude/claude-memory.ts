import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { HookCallbackMatcher, Settings } from "@anthropic-ai/claude-agent-sdk"

export function withoutUserEngram(env: Readonly<Record<string, string | undefined>>): Settings {
  const home = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")
  let plugins: readonly string[] = []
  try {
    const installed = JSON.parse(
      readFileSync(join(home, "plugins", "installed_plugins.json"), "utf8"),
    ) as { readonly plugins?: object } | null
    plugins = Object.keys(installed?.plugins ?? {}).filter((id) => id.startsWith("engram@"))
  } catch {}
  return {
    deniedMcpServers: [{ serverName: "engram" }],
    enabledPlugins: Object.fromEntries(plugins.map((id) => [id, false])),
  }
}

export class ClaudeMemory {
  #pending: string | undefined

  next(context: string | undefined): void {
    this.#pending = context
  }

  hooks(): { UserPromptSubmit: HookCallbackMatcher[] } {
    return {
      UserPromptSubmit: [
        {
          hooks: [
            async () => {
              const additionalContext = this.#pending
              this.#pending = undefined
              return additionalContext === undefined
                ? {}
                : { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } }
            },
          ],
        },
      ],
    }
  }
}
