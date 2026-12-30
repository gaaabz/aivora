import { readFileSync } from "node:fs"
import { join } from "node:path"
import type {
  MentionCommand,
  ModelOptionChoice,
  ModelOptionDescriptor,
  UsageLimitWindow,
} from "@aivora/contracts"
import type { ReportedModel } from "../catalog.ts"
import { killTree } from "../probe-cli.ts"
import type { AuthProbeResult } from "../registry.ts"
import { codexLimits } from "./codex-items.ts"
import {
  type CodexEnv,
  connectCodex,
  handshakeDetails,
  launchCodex,
  waitForExit,
} from "./codex-server.ts"
import type { JsonRpcStdioClient } from "./jsonrpc-stdio.ts"

export interface CodexProbeOptions {
  readonly env?: CodexEnv
  readonly binaryPath?: string
  readonly launchArgs?: readonly string[]
  readonly signal?: AbortSignal
}

const PROBE_REQUEST_TIMEOUT_MS = 10_000
const USAGE_REQUEST_TIMEOUT_MS = 5_000
const HELP_TIMEOUT_MS = 10_000
const MODEL_PAGE_LIMIT = 100
const MODEL_PAGE_CAP = 50
const CODEX_CACHE_WAIT_MS = 3_000
const CODEX_CACHE_POLL_MS = 100

export interface CodexProbeMeta {
  readonly launchedAtMs: number
  readonly codexHome?: string
}

export interface CodexModelListClient {
  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T>
}

type Fields = Record<string, unknown>

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function envOf(options: CodexProbeOptions): CodexEnv {
  return options.env ?? process.env
}

function helpRuns(options: CodexProbeOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let child: ReturnType<typeof launchCodex>
    try {
      child = launchCodex(
        ["app-server", ...(options.launchArgs ?? []), "--help"],
        envOf(options),
        options.binaryPath,
      )
    } catch {
      resolve(false)
      return
    }
    const timer = setTimeout(() => {
      killTree(child)
      resolve(false)
    }, HELP_TIMEOUT_MS)
    options.signal?.addEventListener("abort", () => killTree(child), { once: true })
    child.stdout?.resume()
    child.stderr?.resume()
    child.once("error", () => {
      clearTimeout(timer)
      resolve(false)
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })
}

async function withServer<T>(
  options: CodexProbeOptions,
  run: (client: JsonRpcStdioClient, meta: CodexProbeMeta) => Promise<T>,
): Promise<T> {
  const launchedAtMs = Date.now()
  const connection = connectCodex({
    env: envOf(options),
    ...(options.binaryPath === undefined ? {} : { binaryPath: options.binaryPath }),
    ...(options.launchArgs === undefined ? {} : { launchArgs: options.launchArgs }),
  })
  const abort = () => connection.kill()
  if (options.signal?.aborted === true) abort()
  options.signal?.addEventListener("abort", abort, { once: true })
  try {
    const details = await handshakeDetails(connection.client, PROBE_REQUEST_TIMEOUT_MS)
    const envHome = envOf(options)["CODEX_HOME"]?.trim()
    const codexHome =
      details.codexHome ?? (envHome === undefined || envHome === "" ? undefined : envHome)
    return await run(connection.client, {
      launchedAtMs,
      ...(codexHome === undefined ? {} : { codexHome }),
    })
  } finally {
    options.signal?.removeEventListener("abort", abort)
    connection.kill()
    connection.client.close("probe finished")
    await waitForExit(connection)
  }
}

function titled(value: string): string {
  return value === "" ? value : value[0]?.toUpperCase() + value.slice(1)
}

export function accountResult(result: unknown): AuthProbeResult {
  if (!isObject(result)) return { status: "unknown" }
  const account = result.account
  if (account === null || account === undefined) {
    return result.requiresOpenaiAuth === true
      ? { status: "unauthenticated" }
      : { status: "unknown" }
  }
  if (!isObject(account)) return { status: "unknown" }
  if (account.type === "chatgpt") {
    const plan = str(account.planType)
    return {
      status: "authenticated",
      accountLabel: plan === "" ? "ChatGPT" : `ChatGPT ${titled(plan)}`,
    }
  }
  if (account.type === "apiKey") {
    return { status: "authenticated", accountLabel: "OpenAI API Key" }
  }
  return { status: "authenticated" }
}

async function readUsage(
  client: CodexModelListClient,
  account: unknown,
): Promise<readonly UsageLimitWindow[] | undefined> {
  if (!isObject(account) || account.type !== "chatgpt") return []
  try {
    const result = await client.request(
      "account/rateLimits/read",
      undefined,
      USAGE_REQUEST_TIMEOUT_MS,
    )
    if (!isObject(result)) return undefined
    const byId = isObject(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId : {}
    return codexLimits(byId.codex ?? result.rateLimits)
  } catch {
    return undefined
  }
}

export async function probeCodexAuth(options: CodexProbeOptions = {}): Promise<AuthProbeResult> {
  try {
    if (!(await helpRuns(options))) return { status: "unknown" }
    return await withServer(options, async (client) => {
      const answer = await client.request(
        "account/read",
        { refreshToken: false },
        PROBE_REQUEST_TIMEOUT_MS,
      )
      const result = accountResult(answer)
      if (result.status !== "authenticated" || !isObject(answer)) return result
      const limits = await readUsage(client, answer.account)
      return limits === undefined ? result : { ...result, limits }
    })
  } catch {
    return { status: "unknown" }
  }
}

function tierIds(model: Fields): string[] {
  const tiers: unknown[] = [
    ...(Array.isArray(model.serviceTiers) ? model.serviceTiers : []),
    ...(Array.isArray(model.additionalSpeedTiers) ? model.additionalSpeedTiers : []),
  ]
  const ids = tiers.flatMap((tier) => {
    if (typeof tier === "string") return [tier]
    if (!isObject(tier)) return []
    const id = str(tier.id) || str(tier.name) || str(tier.value)
    return id === "" ? [] : [id]
  })
  return [...new Set(ids)]
}

function reportedModel(model: Fields): ReportedModel | undefined {
  const slug = str(model.model) || str(model.id)
  if (slug === "") return undefined
  const descriptors: ModelOptionDescriptor[] = []
  const fallback = str(model.defaultReasoningEffort)
  const efforts = Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts
    : []
  const choices: ModelOptionChoice[] = efforts.flatMap((entry) => {
    const effort = isObject(entry) ? str(entry.reasoningEffort) : str(entry)
    if (effort === "") return []
    const description = isObject(entry) ? str(entry.description) : ""
    return [
      {
        id: effort,
        label: effort,
        ...(description === "" ? {} : { description }),
        ...(effort === fallback ? { isDefault: true } : {}),
      },
    ]
  })
  if (choices.length > 0) {
    descriptors.push({
      type: "select",
      id: "reasoningEffort",
      label: "Reasoning",
      options: choices,
      ...(fallback === "" ? {} : { currentValue: fallback }),
    })
  }
  const tiers = tierIds(model)
  if (tiers.length > 0) {
    descriptors.push({
      type: "select",
      id: "serviceTier",
      label: "Service tier",
      currentValue: "standard",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        ...tiers
          .filter((tier) => tier !== "standard")
          .map((tier) => ({ id: tier, label: tier === "fast" ? "Fast" : tier })),
      ],
    })
  }
  return {
    slug,
    name: str(model.displayName) || slug,
    optionDescriptors: descriptors,
    ...(model.isDefault === true ? { isDefault: true } : {}),
  }
}

export async function listCodexModels(client: CodexModelListClient): Promise<ReportedModel[]> {
  const models: ReportedModel[] = []
  let cursor: string | undefined
  for (let page = 0; page < MODEL_PAGE_CAP; page += 1) {
    const result = await client.request<unknown>(
      "model/list",
      { limit: MODEL_PAGE_LIMIT, ...(cursor === undefined ? {} : { cursor }) },
      PROBE_REQUEST_TIMEOUT_MS,
    )
    const data = isObject(result) && Array.isArray(result.data) ? result.data : []
    for (const entry of data) {
      const model = isObject(entry) ? reportedModel(entry) : undefined
      if (model !== undefined) models.push(model)
    }
    const next = isObject(result) ? result.nextCursor : undefined
    if (typeof next !== "string" || next === "") break
    cursor = next
  }
  return models
}

export function codexCacheFetchedAtMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value < 1_000_000_000_000 ? value * 1000 : value)
  }
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return codexCacheFetchedAtMs(numeric)
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  return undefined
}

function readCodexCacheFetchedAtMs(codexHome: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(codexHome, "models_cache.json"), "utf8"))
    return isObject(parsed) ? codexCacheFetchedAtMs(parsed["fetched_at"]) : undefined
  } catch {
    return undefined
  }
}

export interface CodexCacheWaitOptions {
  readonly signal?: AbortSignal
  readonly nowMs?: () => number
  readonly sleepMs?: (ms: number) => Promise<void>
  readonly readFetchedAtMs?: (codexHome: string) => number | undefined
  readonly timeoutMs?: number
  readonly pollMs?: number
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

export async function waitForCodexCacheFresh(
  codexHome: string,
  launchedAtMs: number,
  options: CodexCacheWaitOptions = {},
): Promise<boolean> {
  const nowMs = options.nowMs ?? Date.now
  const sleepMs = options.sleepMs ?? defaultSleep
  const readFetchedAtMs = options.readFetchedAtMs ?? readCodexCacheFetchedAtMs
  const deadline = nowMs() + (options.timeoutMs ?? CODEX_CACHE_WAIT_MS)
  for (;;) {
    if (options.signal?.aborted === true) return false
    const fetchedAtMs = readFetchedAtMs(codexHome)
    if (fetchedAtMs !== undefined && fetchedAtMs >= launchedAtMs) return true
    if (nowMs() >= deadline) return false
    await sleepMs(options.pollMs ?? CODEX_CACHE_POLL_MS)
  }
}

export interface CodexListWithCacheOptions extends CodexCacheWaitOptions {
  readonly warn?: (message: string) => void
}

export async function listCodexModelsWithCache(
  client: CodexModelListClient,
  meta: CodexProbeMeta,
  options: CodexListWithCacheOptions = {},
): Promise<ReportedModel[]> {
  const first = await listCodexModels(client)
  let accountType: unknown
  try {
    const account = await client.request<unknown>(
      "account/read",
      { refreshToken: false },
      PROBE_REQUEST_TIMEOUT_MS,
    )
    accountType = isObject(account) && isObject(account.account) ? account.account.type : undefined
  } catch {
    accountType = undefined
  }
  if (accountType !== "chatgpt" || meta.codexHome === undefined) return first
  const fresh = await waitForCodexCacheFresh(meta.codexHome, meta.launchedAtMs, options)
  if (!fresh) {
    const warn = options.warn ?? ((message: string) => console.warn(message))
    warn("Codex model cache was not refreshed after launch; using the first model list.")
    return first
  }
  return listCodexModels(client)
}

export async function probeCodexModels(options: CodexProbeOptions = {}): Promise<ReportedModel[]> {
  return withServer(options, (client, meta) =>
    listCodexModelsWithCache(client, meta, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }),
  )
}

export function listedSkills(result: unknown): readonly MentionCommand[] {
  const folders = isObject(result) && Array.isArray(result.data) ? result.data : []
  return folders
    .flatMap((folder) => (isObject(folder) && Array.isArray(folder.skills) ? folder.skills : []))
    .flatMap((skill) => {
      if (!isObject(skill) || skill.enabled !== true || str(skill.name) === "") return []
      const shown = isObject(skill.interface) ? str(skill.interface.shortDescription) : ""
      const description = shown || str(skill.shortDescription) || str(skill.description)
      return [{ name: str(skill.name), description }]
    })
}

export function readCodexSkills(
  options: CodexProbeOptions,
  cwd: string,
): Promise<readonly MentionCommand[]> {
  return withServer(options, async (client) =>
    listedSkills(await client.request("skills/list", { cwds: [cwd] }, PROBE_REQUEST_TIMEOUT_MS)),
  )
}
