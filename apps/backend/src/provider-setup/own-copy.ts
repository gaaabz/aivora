import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { type DetectedProviderId, PROVIDER_MANIFEST } from "../providers/catalog.ts"
import type { EnvMap } from "../providers/instance-environment.ts"
import { resolveBinary } from "../providers/probe-cli.ts"

export interface OwnUpdate {
  readonly env?: EnvMap
  readonly command?: string
  readonly automatic: boolean
}

const NPM_PACKAGES: Readonly<Record<DetectedProviderId, string>> = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
}

const BREW_CASKS: Readonly<Record<DetectedProviderId, string>> = {
  claude: "claude-code",
  codex: "codex",
}

function usualFolders(env: EnvMap): string[] {
  const home = homedir()
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local")
    return [
      join(home, ".local", "bin"),
      join(local, "Programs", "OpenAI", "Codex", "bin"),
      join(local, "Microsoft", "WinGet", "Links"),
      join(env.APPDATA ?? join(home, "AppData", "Roaming"), "npm"),
    ]
  }
  return [
    join(home, ".local", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    "/usr/local/bin",
  ]
}

export function copyInUsualFolder(driver: DetectedProviderId, env: EnvMap): string | undefined {
  return resolveBinary(PROVIDER_MANIFEST[driver].binary, {
    ...(env.PATHEXT === undefined ? {} : { PATHEXT: env.PATHEXT }),
    PATH: usualFolders(env).join(delimiter),
  })
}

export function ownUpdate(
  driver: DetectedProviderId,
  program: string,
  realpath: (path: string) => string = realpathSync,
): OwnUpdate {
  let real = program
  try {
    real = realpath(program)
  } catch {}
  const shown = program.replaceAll("\\", "/")
  const path = real.replaceAll("\\", "/")
  if (driver === "claude") {
    if (/\/\.local\/bin\/claude\.exe$/i.test(shown) || path.includes("/claude/versions/")) {
      return { automatic: true, command: "claude update" }
    }
    if (/\/winget\//i.test(`${shown}\n${path}`)) {
      return { automatic: false, command: "winget upgrade Anthropic.ClaudeCode" }
    }
  } else {
    const home = /^(.+)\/packages\/standalone\//.exec(path)?.[1]
    if (home !== undefined) {
      return { automatic: true, command: "codex update", env: { CODEX_HOME: home } }
    }
  }
  if (/\/node_modules\/|\/npm\/[^/]+$/i.test(path)) {
    return { automatic: false, command: `npm install -g ${NPM_PACKAGES[driver]}@latest` }
  }
  if (/\/(Cellar|Caskroom)\//.test(path)) {
    return { automatic: false, command: `brew upgrade --cask ${BREW_CASKS[driver]}` }
  }
  return { automatic: false }
}
