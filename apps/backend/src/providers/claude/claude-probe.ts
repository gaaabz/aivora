import type { MentionCommand, ProviderAuthStatus } from "@aivora/contracts"
import type {
  ModelInfo,
  Options,
  SDKControlInitializeResponse,
} from "@anthropic-ai/claude-agent-sdk"
import type { ReportedModel } from "../catalog.ts"
import { cliEnvironment } from "../probe-cli.ts"
import {
  type ClaudeDeps,
  ClaudeInput,
  type ClaudeQueryFn,
  loadClaudeQuery,
} from "./claude-adapter.ts"
import { sanitizeFailureMessage } from "./claude-events.ts"

export type ClaudeAuthUnknownReason = "load-failed" | "init-failed" | "no-account"

export interface ClaudeAuthProbe {
  readonly auth: ProviderAuthStatus
  readonly unknownReason?: ClaudeAuthUnknownReason
  readonly email?: string
  readonly subscriptionType?: string
  readonly tokenSource?: string
  readonly apiKeySource?: string
  readonly models?: readonly ReportedModel[]
}

export interface ClaudeProbeDeps extends ClaudeDeps {
  readonly executable?: string
  readonly extraArgs?: Record<string, string | null>
  readonly signal?: AbortSignal
}

function userSettingsOptions(extraArgs: Record<string, string | null>): Options {
  return {
    ...(Object.keys(extraArgs).length > 0 ? { extraArgs } : {}),
    ...("settings" in extraArgs ? {} : { settings: { disableAllHooks: true } }),
  }
}

const MIN_REDACTED_VALUE_LENGTH = 8

function failureCause(error: unknown, env: NodeJS.ProcessEnv): string {
  const raw = error instanceof Error ? error.message : String(error)
  let cause = raw.replace(/\.? stderr: [\s\S]*$/, "").split("\n", 1)[0] ?? ""
  const values = Object.values(env)
    .filter((value) => value !== undefined && value.length >= MIN_REDACTED_VALUE_LENGTH)
    .sort((a, b) => (b?.length ?? 0) - (a?.length ?? 0))
  for (const value of values) cause = cause.replaceAll(value as string, "[redacted]")
  cause = cause.replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g, "[redacted]")
  const code = (error as { code?: unknown } | null | undefined)?.code
  return sanitizeFailureMessage(typeof code === "string" ? `${code}: ${cause}` : cause)
}

function failed(
  deps: ClaudeProbeDeps,
  unknownReason: "load-failed" | "init-failed",
  error: unknown,
): ClaudeAuthProbe {
  if (deps.signal?.aborted !== true) {
    const what =
      unknownReason === "load-failed"
        ? "the Claude SDK could not be loaded"
        : "the Claude CLI did not start"
    process.stderr.write(
      `aivora-backend: ${what} (${failureCause(error, deps.env ?? process.env)})\n`,
    )
  }
  return { auth: "unknown", unknownReason }
}

async function readInitialization(
  queryFn: ClaudeQueryFn,
  deps: ClaudeProbeDeps,
  withUserSettings: boolean,
  cwd?: string,
): Promise<SDKControlInitializeResponse> {
  deps.signal?.throwIfAborted()
  const input = new ClaudeInput()
  const query = queryFn({
    prompt: input,
    options: {
      ...(deps.executable ? { pathToClaudeCodeExecutable: deps.executable } : {}),
      ...(withUserSettings ? userSettingsOptions(deps.extraArgs ?? {}) : { settingSources: [] }),
      strictMcpConfig: true,
      ...(cwd === undefined ? {} : { cwd }),
      env: cliEnvironment(deps.env ?? process.env),
    },
  })
  const close = (): void => {
    input.end()
    query.close()
  }
  deps.signal?.addEventListener("abort", close, { once: true })
  try {
    return await query.initializationResult()
  } finally {
    deps.signal?.removeEventListener("abort", close)
    close()
  }
}

function present(value: string | undefined): value is string {
  return value !== undefined && value !== "" && value !== "none"
}

export interface ClaudeAccount {
  readonly email?: string
  readonly subscriptionType?: string
  readonly tokenSource?: string
  readonly apiKeySource?: string
  readonly apiProvider?: string
}

export function claudeAuthStatus(account: ClaudeAccount): "authenticated" | "unauthenticated" {
  if (account.apiProvider !== undefined && account.apiProvider !== "firstParty") {
    return "authenticated"
  }
  if (account.tokenSource !== "none") return "authenticated"
  const signedIn =
    present(account.apiKeySource) || present(account.email) || present(account.subscriptionType)
  return signedIn ? "authenticated" : "unauthenticated"
}

function reportedModels(models: readonly ModelInfo[]): readonly ReportedModel[] {
  return models.map((model) => {
    const raw = model as unknown as Record<string, unknown>
    const resolved = typeof raw.resolvedModel === "string" ? raw.resolvedModel : ""
    const displayName = typeof model.displayName === "string" ? model.displayName.trim() : ""
    return {
      slug: model.value,
      ...(displayName === "" ? {} : { name: displayName }),
      ...(resolved.trim() === "" ? {} : { resolvedModel: resolved }),
      ...(model.supportsEffort === true ? { supportsEffort: true } : {}),
      efforts: [...(model.supportedEffortLevels ?? [])],
    }
  })
}

async function readAccount(
  deps: ClaudeProbeDeps,
  withUserSettings: boolean,
): Promise<ClaudeAuthProbe> {
  let queryFn: ClaudeQueryFn
  try {
    queryFn = await loadClaudeQuery(deps)
  } catch (error) {
    return failed(deps, "load-failed", error)
  }
  let initialization: SDKControlInitializeResponse
  try {
    initialization = await readInitialization(queryFn, deps, withUserSettings)
  } catch (error) {
    return failed(deps, "init-failed", error)
  }
  const account = initialization?.account as ClaudeAccount | null | undefined
  if (typeof account !== "object" || account === null) {
    return { auth: "unknown", unknownReason: "no-account" }
  }
  return {
    auth: claudeAuthStatus(account),
    ...(account.email ? { email: account.email } : {}),
    ...(account.subscriptionType ? { subscriptionType: account.subscriptionType } : {}),
    ...(account.tokenSource ? { tokenSource: account.tokenSource } : {}),
    ...(account.apiKeySource ? { apiKeySource: account.apiKeySource } : {}),
    models: reportedModels(initialization.models ?? []),
  }
}

export async function probeClaudeAuth(deps: ClaudeProbeDeps = {}): Promise<ClaudeAuthProbe> {
  const isolated = await readAccount(deps, false)
  if (isolated.auth === "authenticated" || deps.signal?.aborted === true) return isolated
  return readAccount(deps, true)
}

export async function readClaudeCommands(
  deps: ClaudeProbeDeps,
  cwd: string,
): Promise<readonly MentionCommand[]> {
  const { commands } = await readInitialization(await loadClaudeQuery(deps), deps, true, cwd)
  return commands.map(({ name, description }) => ({ name, description }))
}
