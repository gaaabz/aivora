/**
 * Environment contract between Electron main (the parent) and this backend process.
 *
 * The bearer token arrives through the spawn environment, lives in this process'
 * memory only, and is never written to disk or logged.
 */

export interface BackendEnv {
  readonly token: string
  readonly allowedOrigins: readonly string[]
  /**
   * The ACP-speaking agent CLI this launch drives, or `undefined` when none was configured.
   * Absent is a launch without an agent session — the stream route then answers its 404 — never a
   * guess at a binary: the adapter spawns exactly what the owner names here.
   */
  readonly agent?: AgentCommand
  readonly providers?: ProvidersEnv
}

export interface ProvidersEnv {
  readonly claudePath?: string
  readonly codexPath?: string
  readonly disabled?: readonly DetectableProvider[]
}

export type DetectableProvider = "claude" | "codex"

/** The command the backend spawns as its ACP peer: one executable, and its arguments. */
export interface AgentCommand {
  readonly command: string
  readonly args: readonly string[]
}

export const BACKEND_TOKEN_ENV = "AIVORA_BACKEND_TOKEN"
export const ALLOWED_ORIGINS_ENV = "AIVORA_ALLOWED_ORIGINS"
export const AGENT_COMMAND_ENV = "AIVORA_AGENT_COMMAND"
export const AGENT_ARGS_ENV = "AIVORA_AGENT_ARGS"
export const CLAUDE_PATH_ENV = "AIVORA_CLAUDE_PATH"
export const CODEX_PATH_ENV = "AIVORA_CODEX_PATH"
export const PROVIDERS_DISABLED_ENV = "AIVORA_PROVIDERS_DISABLED"

const DETECTABLE_PROVIDERS: readonly DetectableProvider[] = ["claude", "codex"]

function parseBinaryPath(name: string, raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const path = raw.trim()
  if (path.length === 0) throw new Error(`${name} must name a binary`)
  return path
}

function parseDisabledProviders(raw: string | undefined): DetectableProvider[] | undefined {
  if (raw === undefined || raw.length === 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${PROVIDERS_DISABLED_ENV} is not valid JSON`)
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${PROVIDERS_DISABLED_ENV} must be a JSON array of provider ids`)
  }
  return parsed.map((entry) => {
    if (!(DETECTABLE_PROVIDERS as readonly unknown[]).includes(entry)) {
      throw new Error(`${PROVIDERS_DISABLED_ENV} entry is not a provider id: ${String(entry)}`)
    }
    return entry as DetectableProvider
  })
}

function parseProvidersEnv(env: Record<string, string | undefined>): ProvidersEnv | undefined {
  const claudePath = parseBinaryPath(CLAUDE_PATH_ENV, env[CLAUDE_PATH_ENV])
  const codexPath = parseBinaryPath(CODEX_PATH_ENV, env[CODEX_PATH_ENV])
  const disabled = parseDisabledProviders(env[PROVIDERS_DISABLED_ENV])
  if (claudePath === undefined && codexPath === undefined && disabled === undefined)
    return undefined
  return {
    ...(claudePath === undefined ? {} : { claudePath }),
    ...(codexPath === undefined ? {} : { codexPath }),
    ...(disabled === undefined ? {} : { disabled }),
  }
}

function parseAllowedOrigins(raw: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${ALLOWED_ORIGINS_ENV} is not valid JSON`)
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${ALLOWED_ORIGINS_ENV} must be a non-empty JSON array of origins`)
  }
  return parsed.map((entry) => {
    if (typeof entry !== "string" || entry.length === 0) {
      throw new Error(`${ALLOWED_ORIGINS_ENV} entries must be non-empty strings`)
    }
    let origin: string
    try {
      const { protocol, host } = new URL(entry)
      origin = host === "" ? "null" : `${protocol}//${host}`
    } catch {
      throw new Error(`${ALLOWED_ORIGINS_ENV} entry is not an origin: ${entry}`)
    }
    if (origin !== entry) {
      throw new Error(`${ALLOWED_ORIGINS_ENV} entry is not a bare origin: ${entry}`)
    }
    return origin
  })
}

/** The arguments of the agent command, as its own launch declares them; absent means none. */
function parseAgentArgs(raw: string | undefined): string[] {
  if (raw === undefined || raw.length === 0) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${AGENT_ARGS_ENV} is not valid JSON`)
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${AGENT_ARGS_ENV} must be a JSON array of arguments`)
  }
  return parsed.map((entry) => {
    if (typeof entry !== "string" || entry.length === 0) {
      throw new Error(`${AGENT_ARGS_ENV} entries must be non-empty strings`)
    }
    return entry
  })
}

/**
 * The agent command, or the refusal that names the field. One executable and its own arguments,
 * never a shell string: the backend spawns `command` with `args` and nothing splits a quote.
 */
function parseAgentCommand(env: Record<string, string | undefined>): AgentCommand | undefined {
  const rawCommand = env[AGENT_COMMAND_ENV]
  const rawArgs = env[AGENT_ARGS_ENV]
  if (rawCommand === undefined) {
    // Arguments with nothing to run them are a malformed contract, not an empty one.
    if (rawArgs !== undefined && rawArgs.length > 0) {
      throw new Error(`${AGENT_ARGS_ENV} requires ${AGENT_COMMAND_ENV}`)
    }
    return undefined
  }
  const command = rawCommand.trim()
  if (command.length === 0) {
    throw new Error(`${AGENT_COMMAND_ENV} must name a command`)
  }
  return { command, args: parseAgentArgs(rawArgs) }
}

/** Reads and validates the backend environment. Throws with a token-free message. */
export function readBackendEnv(env: Record<string, string | undefined>): BackendEnv {
  const token = env[BACKEND_TOKEN_ENV]
  if (typeof token !== "string" || token.length === 0) {
    throw new Error(`${BACKEND_TOKEN_ENV} is required`)
  }
  const rawOrigins = env[ALLOWED_ORIGINS_ENV]
  if (typeof rawOrigins !== "string" || rawOrigins.length === 0) {
    throw new Error(`${ALLOWED_ORIGINS_ENV} is required`)
  }
  const agent = parseAgentCommand(env)
  const providers = parseProvidersEnv(env)
  return {
    token,
    allowedOrigins: parseAllowedOrigins(rawOrigins),
    ...(agent === undefined ? {} : { agent }),
    ...(providers === undefined ? {} : { providers }),
  }
}
