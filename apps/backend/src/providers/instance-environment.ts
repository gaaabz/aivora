import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { ProviderEnvironmentVariable } from "@aivora/contracts"
import type { DetectedProviderId } from "./catalog.ts"
import { cliEnvironment } from "./probe-cli.ts"

export const INSTANCE_HOME_VARIABLES: Readonly<Record<DetectedProviderId, string>> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
}

export type EnvMap = Record<string, string | undefined>

export function expandInstanceHome(path: string, homeDir: string = homedir()): string {
  if (path === "~") return homeDir
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homeDir, path.slice(2))
  return path
}

export function mergeInstanceEnvironment(
  baseEnv: EnvMap,
  variables: readonly ProviderEnvironmentVariable[],
  secrets: ReadonlyMap<string, string> | undefined,
  platform: string = process.platform,
): EnvMap {
  const env: EnvMap = cliEnvironment(baseEnv)
  const set = (name: string, value: string): void => {
    if (platform === "win32") {
      for (const key of Object.keys(env)) {
        if (key !== name && key.toLowerCase() === name.toLowerCase()) delete env[key]
      }
    }
    env[name] = value
  }
  for (const variable of variables) {
    if (variable.sensitive) {
      const secret = secrets?.get(variable.name)
      if (secret !== undefined) set(variable.name, secret)
    } else {
      set(variable.name, variable.value ?? "")
    }
  }
  return env
}

export function resolveInstanceHomeDir(
  driver: DetectedProviderId,
  input: {
    readonly homePath?: string
    readonly variables?: readonly ProviderEnvironmentVariable[]
    readonly secrets?: ReadonlyMap<string, string>
    readonly baseEnv: EnvMap
    readonly homeDir?: string
  },
): string {
  const homeDir = input.homeDir ?? homedir()
  const homePath = input.homePath?.trim()
  if (homePath !== undefined && homePath !== "") return expandInstanceHome(homePath, homeDir)
  const variableName = INSTANCE_HOME_VARIABLES[driver]
  const fromVariables = (input.variables ?? []).find((variable) => variable.name === variableName)
  if (fromVariables !== undefined) {
    const value = fromVariables.sensitive
      ? input.secrets?.get(fromVariables.name)
      : fromVariables.value
    if (value !== undefined && value.trim() !== "") {
      return expandInstanceHome(value.trim(), homeDir)
    }
  }
  const inherited = input.baseEnv[variableName]?.trim()
  if (inherited !== undefined && inherited !== "") return expandInstanceHome(inherited, homeDir)
  return join(homeDir, driver === "claude" ? ".claude" : ".codex")
}

export function instanceContinuationKey(
  driver: DetectedProviderId,
  directory: string,
  realpath: (path: string) => string = (path) => realpathSync(path),
): string {
  let canonical: string
  try {
    canonical = realpath(directory)
  } catch {
    canonical = resolve(directory)
  }
  return `${driver}:home:${canonical}`
}
