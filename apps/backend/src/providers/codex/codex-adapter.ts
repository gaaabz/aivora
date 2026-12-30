import { randomUUID } from "node:crypto"
import {
  ASK_PERSON_TOOL,
  CHAT_BROWSER_TOOLS,
  type InteractionMode,
  type ModelSelection,
  PREPARE_PIECE_TOOL,
  type PromptAttachment,
  type ProviderFailure,
  type RuntimeMode,
  type UsageLimitWindow,
  type UserInputAnswers,
  type UserQuestion,
  VIEW_IMAGE_TOOL,
  VIEW_VIDEO_TOOL,
} from "@aivora/contracts"
import type { AgentToolDefinition } from "../../agent-tools/agent-tool.ts"
import type { AgentTools } from "../../agent-tools/agent-tools.ts"
import {
  type ProviderAdapter,
  type ProviderEventBody,
  ProviderEventHub,
  type ProviderEventStream,
  type ThreadHandle,
  type ThreadResume,
  type ThreadStart,
  type TurnInput,
} from "../adapter.ts"
import { codexInput } from "../attachments.ts"
import { RequestBroker } from "../request-broker.ts"
import {
  createProviderSettingsStore,
  type ProviderRuntimeConfig,
  type ProviderSettingsSource,
  providerDisabledMessage,
} from "../settings-store.ts"
import {
  APPROVAL_METHODS,
  APPROVAL_OPTIONS,
  answersResponse,
  approvalKind,
  approvalPrompt,
  approvalReason,
  approvalResponse,
  readDecision,
  toQuestions,
  USER_INPUT_REQUEST,
} from "./codex-approvals.ts"
import { CodexItemMapper, codexLimits, codexUsage, failureText } from "./codex-items.ts"
import {
  type CodexSandboxPolicy,
  codexCollaborationMode,
  codexTurnPolicy,
  DEFAULT_RUNTIME_MODE,
} from "./codex-policy.ts"
import {
  type CodexConnection,
  type CodexEnv,
  connectCodex,
  DEFAULT_REQUEST_TIMEOUT_MS,
  EXIT_WAIT_MS,
  handshake,
  waitForExit,
} from "./codex-server.ts"
import { JsonRpcError, JsonRpcTimeoutError, METHOD_NOT_FOUND } from "./jsonrpc-stdio.ts"

export interface CodexModeInput {
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
}

export type CodexThreadStart = ThreadStart & CodexModeInput
export type CodexThreadResume = ThreadResume & CodexModeInput
export type CodexTurnInput = TurnInput & CodexModeInput

export interface CodexAdapter extends ProviderAdapter {
  readonly provider: "codex"
  start(input: CodexThreadStart): Promise<ThreadHandle>
  resume(input: CodexThreadResume): Promise<ThreadHandle>
  sendTurn(input: CodexTurnInput): Promise<void>
  steer(threadId: string, text: string, attachments?: readonly PromptAttachment[]): Promise<void>
  compact(threadId: string): Promise<void>
  dispose(): Promise<void>
}

export interface CodexDeps {
  readonly env?: CodexEnv
  readonly requestTimeoutMs?: number
  readonly now?: () => string
  readonly broker?: RequestBroker
  readonly settings?: ProviderSettingsSource
  readonly instanceId?: string
  readonly contextWindowTokens?: (slug: string) => number | undefined
  readonly tools?: AgentTools
}

type Fields = Record<string, unknown>

const CLIENT_CONTEXT_KEY = "aivora_client"
const MEMORY_CONTEXT_KEY = "aivora_memory"
const ENGRAM_COMMAND = /(^|[\\/])engram(\.exe)?$/i
const TOOL_CALL = "item/tool/call"
const DIRECT_NAMESPACE = "aivora"
const DIRECT_TOOLS: ReadonlySet<string> = new Set([
  ASK_PERSON_TOOL,
  PREPARE_PIECE_TOOL,
  VIEW_IMAGE_TOOL,
  VIEW_VIDEO_TOOL,
  ...Object.values(CHAT_BROWSER_TOOLS),
])
const DIRECT_TOOLS_SETTING = "features.code_mode.direct_only_tool_namespaces"
const EFFORT_UPDATES_SETTING = "features.reasoning_effort_override"

function isDecision(response: unknown): boolean {
  try {
    readDecision(response)
    return true
  } catch {
    return false
  }
}

function isAnswers(response: unknown): boolean {
  return isObject(response) && isObject(response.answers)
}

function answerLists(questions: readonly UserQuestion[], response: unknown): UserInputAnswers {
  const wire = answersResponse(questions, response) as {
    answers: Record<string, { answers: string[] }>
  }
  return Object.fromEntries(Object.entries(wire.answers).map(([id, value]) => [id, value.answers]))
}

interface ModelInfo {
  readonly names: readonly string[]
  readonly defaultEffort: string | undefined
}

function dynamicTools(definitions: readonly AgentToolDefinition[]): readonly Fields[] {
  const functions = (direct: boolean) =>
    definitions
      .filter(({ name }) => DIRECT_TOOLS.has(name) === direct)
      .map((definition) => ({ type: "function", ...definition }))
  return [
    {
      type: "namespace",
      name: DIRECT_NAMESPACE,
      description:
        "Aivora tools that ask the person or show you a picture. They are always available: call them directly, because exec does not list them.",
      tools: functions(true),
    },
    ...functions(false),
  ]
}

interface Server {
  readonly connection: CodexConnection
  readonly signature: string
  superseded: boolean
  dead: boolean
  ready: Promise<void>
  models: Promise<readonly ModelInfo[]> | undefined
  readonly opening: Set<{ readonly threadId: string }>
  readonly pastTurns: Set<string>
}

interface CodexThread {
  readonly id: string
  readonly cwd: string
  readonly mapper: CodexItemMapper
  codexId: string
  server: Server
  selection: ModelSelection
  turnId: string | undefined
  runActive: boolean
  resumedEffort: string | undefined
  resumedServiceTier: string | undefined
  attaching: Promise<void> | undefined
}

const MODEL_PAGE_LIMIT = 100
const MODEL_PAGE_CAP = 50

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function selectionText(selection: ModelSelection, id: string): string | undefined {
  const value = selection.options.find((option) => option.id === id)?.value
  return typeof value === "string" && value !== "" && value !== "default" ? value : undefined
}

function contextOf({ instructions, memory }: Pick<TurnInput, "instructions" | "memory">) {
  if (instructions === undefined && memory === undefined) return {}
  return {
    additionalContext: {
      ...(instructions === undefined
        ? {}
        : { [CLIENT_CONTEXT_KEY]: { kind: "application", value: instructions } }),
      ...(memory === undefined
        ? {}
        : { [MEMORY_CONTEXT_KEY]: { kind: "untrusted", value: memory } }),
    },
  }
}

function sandboxMode(policy: CodexSandboxPolicy): string {
  switch (policy.type) {
    case "readOnly":
      return "read-only"
    case "workspaceWrite":
      return "workspace-write"
    case "dangerFullAccess":
      return "danger-full-access"
  }
}

function errorFailure(error: unknown): ProviderFailure {
  const message = failureText(error instanceof Error ? error.message : String(error))
  if (error instanceof JsonRpcError) {
    return { class: "provider_error", message, code: String(error.code) }
  }
  return { class: "transport_error", message, retryable: true }
}

function turnFailure(
  turn: Fields,
  limits: readonly UsageLimitWindow[],
  model: string,
): ProviderFailure {
  const error = isObject(turn.error) ? turn.error : {}
  const message = failureText(str(error.message) || "Codex turn failed")
  const info = error.codexErrorInfo
  const infoName =
    typeof info === "string" ? info : isObject(info) ? Object.keys(info)[0] : undefined
  const rejected = limits.find((window) => window.status === "rejected")
  const code = infoName === undefined ? {} : { code: infoName }
  if (infoName === "usageLimitExceeded" || rejected !== undefined) {
    return {
      class: "usage_limit",
      message,
      ...code,
      ...(rejected?.resetsAt === undefined ? {} : { resetAt: rejected.resetsAt }),
    }
  }
  if (infoName === "modelNotFound") {
    return {
      class: "provider_error",
      message: `Tu cuenta de Codex no admite el modelo «${model}». Elige otro para continuar.`,
      ...code,
    }
  }
  return { class: "provider_error", message, ...code }
}

export function createCodexAdapter(deps: CodexDeps = {}): CodexAdapter {
  const env = deps.env ?? process.env
  const settings = deps.settings ?? createProviderSettingsStore()
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const now = deps.now
  const hub = new ProviderEventHub()
  const broker = deps.broker ?? new RequestBroker(now)
  const threads = new Map<string, CodexThread>()
  const byCodexId = new Map<string, CodexThread>()
  const servers = new Set<Server>()
  const closes = new Map<string, number>()
  let current: Server | undefined
  let lastLimits: readonly UsageLimitWindow[] = []
  let disposed = false

  function emit(thread: CodexThread, events: readonly ProviderEventBody[]): void {
    if (!isOpen(thread)) return
    for (const event of events) hub.emit(thread.id, event)
  }

  function failRun(thread: CodexThread, failure: ProviderFailure): void {
    if (!thread.runActive) return
    thread.runActive = false
    emit(thread, thread.mapper.endRun("failed", failure))
    retireIfSuperseded(thread.server)
  }

  function onServerClosed(server: Server, reason: string): void {
    if (server.dead) return
    server.dead = true
    if (current === server) current = undefined
    server.connection.kill()
    if (disposed) return
    for (const thread of threads.values()) {
      if (thread.server !== server) continue
      broker.expire({ provider: "codex", threadId: thread.id })
      failRun(thread, {
        class: "transport_error",
        message: failureText(`Codex app-server stopped: ${reason}`),
        retryable: true,
      })
    }
  }

  function retire(server: Server, reason: string): void {
    server.connection.client.close(reason)
  }

  function retireIfSuperseded(server: Server): void {
    if (!server.superseded || server.dead || server.opening.size > 0) return
    for (const thread of threads.values()) {
      if (thread.server === server && thread.runActive) return
    }
    retire(server, "superseded by new settings")
  }

  async function call<T = unknown>(server: Server, method: string, params: unknown): Promise<T> {
    try {
      return await server.connection.client.request<T>(method, params, requestTimeoutMs)
    } catch (error) {
      if (error instanceof JsonRpcTimeoutError) retire(server, error.message)
      throw error
    }
  }

  function launch(config: ProviderRuntimeConfig, signature: string): Server {
    const connection = connectCodex({
      env: config.env,
      binaryPath: config.command,
      launchArgs: config.launchArgs,
      onNotification: (method, params) => onNotification(server, method, params),
      onRequest: (method, params) => onRequest(server, method, params),
      onClose: (reason) => onServerClosed(server, reason),
    })
    const server: Server = {
      connection,
      signature,
      superseded: false,
      dead: false,
      ready: Promise.resolve(),
      models: undefined,
      opening: new Set(),
      pastTurns: new Set(),
    }
    servers.add(server)
    void connection.exited.then(() => servers.delete(server))
    server.ready = handshake(connection.client, requestTimeoutMs).then(() => undefined)
    return server
  }

  function inUse(server: Server): boolean {
    return (
      server.opening.size > 0 || [...threads.values()].some((thread) => thread.server === server)
    )
  }

  function currentServer(): Server {
    if (disposed) throw new Error("Codex adapter is disposed")
    const config = settings.runtime(deps.instanceId ?? "codex", env)
    if (!config.enabled) throw new Error(providerDisabledMessage(config.displayName))
    const signature = JSON.stringify([config.command, config.launchArgs, config.env])
    if (current === undefined || current.dead || current.signature !== signature) {
      const previous = current
      current = launch(config, signature)
      if (previous !== undefined && !previous.dead) {
        previous.superseded = true
        retireIfSuperseded(previous)
      }
    }
    return current
  }

  async function onServer<T>(threadId: string, work: (server: Server) => Promise<T>): Promise<T> {
    const server = currentServer()
    const opening = { threadId }
    server.opening.add(opening)
    try {
      try {
        await server.ready
      } catch (error) {
        retire(server, error instanceof Error ? error.message : String(error))
        throw error
      }
      return await work(server)
    } finally {
      server.opening.delete(opening)
      retireIfSuperseded(server)
      if (!inUse(server)) retire(server, "no thread remains on the server")
    }
  }

  async function loadModels(server: Server): Promise<readonly ModelInfo[]> {
    const models: ModelInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < MODEL_PAGE_CAP; page += 1) {
      const result = await call<Fields>(server, "model/list", {
        limit: MODEL_PAGE_LIMIT,
        ...(cursor === undefined ? {} : { cursor }),
      })
      const data = isObject(result) && Array.isArray(result.data) ? result.data : []
      for (const model of data) {
        if (!isObject(model)) continue
        models.push({
          names: [str(model.model), str(model.id)].filter((name) => name !== ""),
          defaultEffort: str(model.defaultReasoningEffort) || undefined,
        })
      }
      const next = isObject(result) ? result.nextCursor : undefined
      if (typeof next !== "string" || next === "") break
      cursor = next
    }
    return models
  }

  async function defaultEffort(server: Server, model: string): Promise<string | undefined> {
    server.models ??= loadModels(server)
    try {
      const models = await server.models
      return models.find((info) => info.names.includes(model))?.defaultEffort
    } catch {
      server.models = undefined
      return undefined
    }
  }

  async function readLimits(thread: CodexThread): Promise<void> {
    try {
      const result = await call<Fields>(thread.server, "account/rateLimits/read", undefined)
      const limits = codexLimits(isObject(result) ? result.rateLimits : undefined)
      if (limits.length === 0) return
      lastLimits = limits
      emit(thread, [{ type: "limits.updated", limits }])
    } catch {
      return
    }
  }

  function applyResumed(thread: CodexThread, result: unknown): void {
    if (!isObject(result)) return
    thread.resumedEffort = str(result.reasoningEffort) || thread.resumedEffort
    thread.resumedServiceTier = str(result.serviceTier) || thread.resumedServiceTier
  }

  async function threadConfig(server: Server, cwd: string): Promise<Fields> {
    return {
      config: {
        [EFFORT_UPDATES_SETTING]: false,
        ...(deps.tools === undefined ? {} : { [DIRECT_TOOLS_SETTING]: [DIRECT_NAMESPACE] }),
        ...(await withoutUserEngram(server, cwd)),
      },
    }
  }

  async function withoutUserEngram(server: Server, cwd: string): Promise<Fields> {
    if (deps.tools?.ownsMemory !== true) return {}
    const result = await call<Fields>(server, "config/read", { cwd }).catch((error: unknown) => {
      process.stderr.write(`aivora-backend: codex config was not read (${String(error)})\n`)
      return {} as Fields
    })
    const config = isObject(result.config) ? result.config : {}
    const servers = Object.entries(isObject(config.mcp_servers) ? config.mcp_servers : {})
    const plugins = Object.keys(isObject(config.plugins) ? config.plugins : {})
    const off = [
      ...servers
        .filter(
          ([name, entry]) =>
            name === "engram" || (isObject(entry) && ENGRAM_COMMAND.test(str(entry.command))),
        )
        .map(([name]) => `mcp_servers.${name}.enabled`),
      ...plugins
        .filter((name) => name.startsWith("engram@"))
        .map((name) => `plugins.${name}.enabled`),
    ]
    return Object.fromEntries(off.map((key) => [key, false]))
  }

  async function resumeOnServer(thread: CodexThread, server: Server): Promise<void> {
    const result = await call<Fields>(server, "thread/resume", {
      threadId: thread.codexId,
      cwd: thread.cwd,
      model: thread.selection.model,
      ...(await threadConfig(server, thread.cwd)),
    })
    if (!isOpen(thread)) throw closedError(thread.id)
    const resumed = isObject(result) && isObject(result.thread) ? str(result.thread.id) : ""
    if (resumed !== "") thread.codexId = resumed
    thread.server = server
    byCodexId.set(thread.codexId, thread)
    applyResumed(thread, result)
    await readLimits(thread)
  }

  function reattach(thread: CodexThread): Promise<void> {
    thread.attaching ??= onServer(thread.id, (server) => resumeOnServer(thread, server)).finally(
      () => {
        thread.attaching = undefined
      },
    )
    return thread.attaching
  }

  async function runTurn(
    thread: CodexThread,
    input: readonly unknown[],
    selection: ModelSelection,
    mode: CodexModeInput & Pick<TurnInput, "instructions" | "memory">,
  ): Promise<void> {
    if (thread.turnId !== undefined) thread.server.pastTurns.add(thread.turnId)
    thread.turnId = undefined
    emit(thread, thread.mapper.beginRun(randomUUID()))
    thread.runActive = true
    try {
      const server = thread.server
      const effort =
        selectionText(selection, "reasoningEffort") ??
        thread.resumedEffort ??
        (await defaultEffort(server, selection.model))
      if (!isOpen(thread)) return
      const serviceTier = selectionText(selection, "serviceTier") ?? thread.resumedServiceTier
      const policy = codexTurnPolicy(mode.runtimeMode ?? DEFAULT_RUNTIME_MODE)
      const result = await call<Fields>(server, "turn/start", {
        threadId: thread.codexId,
        input,
        ...contextOf(mode),
        model: selection.model,
        ...(effort === undefined ? {} : { effort }),
        ...(serviceTier === undefined ? {} : { serviceTier }),
        summary: "auto",
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: policy.approvalsReviewer,
        sandboxPolicy: policy.sandboxPolicy,
        collaborationMode: codexCollaborationMode(
          mode.interactionMode ?? "default",
          selection.model,
          effort ?? null,
        ),
      })
      const turnId = isObject(result) && isObject(result.turn) ? str(result.turn.id) : ""
      if (turnId !== "") thread.turnId = turnId
      if (!isOpen(thread)) abandonTurn(thread)
    } catch (error) {
      failRun(thread, errorFailure(error))
    }
  }

  function closedError(threadId: string): Error {
    return new Error(`Codex thread ${threadId} was closed while it was starting`)
  }

  function closeGuard(threadId: string): () => void {
    const count = closes.get(threadId) ?? 0
    return () => {
      if ((closes.get(threadId) ?? 0) !== count) throw closedError(threadId)
    }
  }

  function isOpen(thread: CodexThread): boolean {
    return threads.get(thread.id) === thread
  }

  function openThread(threadId: string): CodexThread {
    const thread = threads.get(threadId)
    if (thread === undefined) throw new Error(`Codex thread ${threadId} is not open`)
    return thread
  }

  function interruptTurn(thread: CodexThread): void {
    if (thread.turnId === undefined || thread.server.dead) return
    call(thread.server, "turn/interrupt", {
      threadId: thread.codexId,
      turnId: thread.turnId,
    }).catch(() => undefined)
  }

  function abandonTurn(thread: CodexThread): void {
    if (thread.turnId !== undefined) thread.server.pastTurns.add(thread.turnId)
    interruptTurn(thread)
  }

  function requestApproval(thread: CodexThread, method: string, params: Fields): Promise<unknown> {
    const requestId = randomUUID()
    const pending = broker.open({
      threadId: thread.id,
      provider: "codex",
      item: {
        ...thread.mapper.base(`approval:${requestId}`, "waiting"),
        type: "approval_request",
        requestId,
        requestKind: approvalKind(method, params),
        prompt: approvalPrompt(method, params),
        reason: approvalReason(params),
        options: APPROVAL_OPTIONS,
        live: true,
      },
      emit: (body) => hub.emit(thread.id, body),
      validate: isDecision,
    })
    return pending.outcome.then((outcome) => {
      if (outcome.kind !== "resolved" || !isDecision(outcome.response)) {
        return approvalResponse(method, params, "cancel")
      }
      const decision = readDecision(outcome.response)
      if (decision === "cancel") interruptTurn(thread)
      return approvalResponse(method, params, decision)
    })
  }

  function requestUserInput(thread: CodexThread, params: Fields): Promise<unknown> {
    const requestId = randomUUID()
    const questions: UserQuestion[] = toQuestions(params)
    const pending = broker.open({
      threadId: thread.id,
      provider: "codex",
      item: {
        ...thread.mapper.base(`input:${requestId}`, "waiting"),
        type: "user_input_request",
        requestId,
        questions,
      },
      emit: (body) => hub.emit(thread.id, body),
      validate: isAnswers,
      complete: (item, response) =>
        item.type === "user_input_request"
          ? { ...item, answers: answerLists(questions, response) }
          : item,
    })
    return pending.outcome.then((outcome) =>
      answersResponse(questions, outcome.kind === "resolved" ? outcome.response : {}),
    )
  }

  async function callTool(tools: AgentTools, thread: CodexThread, params: Fields) {
    const {
      ok,
      text,
      preview,
      previewMime = "image/jpeg",
    } = await tools.call(thread.id, str(params.tool), params.arguments)
    const answer = (shown: string, ...image: Fields[]) => ({
      contentItems: [{ type: "inputText", text: shown }, ...image],
      success: ok,
    })
    if (preview === undefined) return answer(text)
    if (DIRECT_TOOLS.has(str(params.tool))) {
      const imageUrl = `data:${previewMime};base64,${preview}`
      return answer(text, { type: "inputImage", imageUrl })
    }
    const [, id] = /"(?:imageId|recreationId)":"([^"]+)"/.exec(text) ?? []
    return answer(
      `${text}\nThe picture is not in this answer: see your design with ${VIEW_IMAGE_TOOL} and the id ${id} before you go on.`,
    )
  }

  function onRequest(server: Server, method: string, params: unknown): Promise<unknown> {
    const tools = method === TOOL_CALL ? deps.tools : undefined
    const known =
      tools !== undefined || APPROVAL_METHODS.has(method) || method === USER_INPUT_REQUEST
    if (!known) return Promise.reject(new JsonRpcError(METHOD_NOT_FOUND, "method not found"))
    const fields = isObject(params) ? params : {}
    const thread = byCodexId.get(str(fields.threadId))
    if (
      thread === undefined ||
      thread.server !== server ||
      server.pastTurns.has(str(fields.turnId))
    ) {
      return Promise.reject(new JsonRpcError(-32602, "unknown thread"))
    }
    if (tools !== undefined) return callTool(tools, thread, fields)
    return method === USER_INPUT_REQUEST
      ? requestUserInput(thread, fields)
      : requestApproval(thread, method, fields)
  }

  function finishTurn(thread: CodexThread, turn: Fields): void {
    if (!thread.runActive) return
    const status = turn.status
    if (status !== "completed" && status !== "interrupted" && status !== "failed") return
    broker.expire({ provider: "codex", threadId: thread.id })
    thread.runActive = false
    emit(
      thread,
      status === "failed"
        ? thread.mapper.endRun("failed", turnFailure(turn, lastLimits, thread.selection.model))
        : thread.mapper.endRun(status),
    )
    retireIfSuperseded(thread.server)
  }

  function onNotification(server: Server, method: string, params: unknown): void {
    const fields = isObject(params) ? params : {}
    if (method === "account/rateLimits/updated") {
      const limits = codexLimits(fields.rateLimits)
      if (limits.length === 0) return
      lastLimits = limits
      for (const thread of threads.values()) {
        if (thread.server === server) emit(thread, [{ type: "limits.updated", limits }])
      }
      return
    }
    const thread = byCodexId.get(str(fields.threadId))
    if (thread === undefined || thread.server !== server) return
    const turnId = isObject(fields.turn) ? str(fields.turn.id) : str(fields.turnId)
    if (server.pastTurns.has(turnId)) return
    const itemId = str(fields.itemId)
    const delta = str(fields.delta)
    switch (method) {
      case "turn/started":
        if (turnId !== "") thread.turnId = turnId
        return
      case "item/started":
        emit(thread, thread.mapper.item(fields.item, false))
        return
      case "item/completed":
        emit(thread, thread.mapper.item(fields.item, true))
        return
      case "item/agentMessage/delta":
        emit(thread, thread.mapper.delta("agent", itemId, delta))
        return
      case "item/plan/delta":
        emit(thread, thread.mapper.delta("plan", itemId, delta))
        return
      case "item/commandExecution/outputDelta":
        emit(thread, thread.mapper.delta("command", itemId, delta))
        return
      case "item/reasoning/summaryTextDelta":
        emit(thread, thread.mapper.reasoningDelta(itemId, delta, "summary"))
        return
      case "item/reasoning/textDelta":
        emit(thread, thread.mapper.reasoningDelta(itemId, delta, "raw"))
        return
      case "item/reasoning/summaryPartAdded":
        emit(thread, thread.mapper.reasoningDelta(itemId, "", "break"))
        return
      case "turn/plan/updated":
        emit(thread, thread.mapper.todo(turnId || (thread.turnId ?? ""), fields.plan))
        return
      case "thread/tokenUsage/updated": {
        const usage = codexUsage(
          fields.tokenUsage,
          deps.contextWindowTokens?.(thread.selection.model),
        )
        if (usage !== undefined) emit(thread, [{ type: "usage.updated", usage }])
        return
      }
      case "turn/completed":
        finishTurn(thread, isObject(fields.turn) ? fields.turn : {})
        return
      default:
        return
    }
  }

  function register(
    threadId: string,
    cwd: string,
    selection: ModelSelection,
    codexId: string,
    server: Server,
  ): CodexThread {
    const thread: CodexThread = {
      id: threadId,
      cwd,
      mapper: new CodexItemMapper(cwd, now),
      codexId,
      server,
      selection,
      turnId: undefined,
      runActive: false,
      resumedEffort: undefined,
      resumedServiceTier: undefined,
      attaching: undefined,
    }
    threads.set(threadId, thread)
    byCodexId.set(codexId, thread)
    return thread
  }

  function forget(thread: CodexThread): void {
    if (isOpen(thread)) threads.delete(thread.id)
    if (byCodexId.get(thread.codexId) === thread) byCodexId.delete(thread.codexId)
  }

  return {
    provider: "codex",
    supportsProviderSwitching: true,

    async injectHistory(threadId, injection) {
      const thread = openThread(threadId)
      if (thread.server.dead) throw new Error("Codex server is not available")
      const items = [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: injection.coverage }],
        },
        ...injection.messages.map((message) => ({
          type: "message",
          role: message.role,
          content: [
            {
              type: message.role === "user" ? "input_text" : "output_text",
              text: message.text,
            },
          ],
        })),
      ]
      await call(thread.server, "thread/inject_items", {
        threadId: thread.codexId,
        items,
      })
    },

    async start(input) {
      if (threads.has(input.threadId))
        throw new Error(`Codex thread ${input.threadId} is already open`)
      const assertOpen = closeGuard(input.threadId)
      return onServer(input.threadId, async (server) => {
        assertOpen()
        const policy = codexTurnPolicy(input.runtimeMode ?? DEFAULT_RUNTIME_MODE)
        const result = await call<Fields>(server, "thread/start", {
          model: input.selection.model,
          cwd: input.cwd,
          approvalPolicy: policy.approvalPolicy,
          approvalsReviewer: policy.approvalsReviewer,
          sandbox: sandboxMode(policy.sandboxPolicy),
          ...(await threadConfig(server, input.cwd)),
          ...(deps.tools === undefined
            ? {}
            : { dynamicTools: dynamicTools(deps.tools.definitions) }),
        })
        const codexId = isObject(result) && isObject(result.thread) ? str(result.thread.id) : ""
        if (codexId === "") throw new Error("thread/start did not return a thread id")
        assertOpen()
        const thread = register(input.threadId, input.cwd, input.selection, codexId, server)
        await readLimits(thread)
        assertOpen()
        if (!input.deferTurn)
          await runTurn(thread, codexInput(input.text, input.attachments), input.selection, input)
        assertOpen()
        return { resumeId: thread.codexId }
      })
    },

    async resume(input) {
      if (threads.has(input.threadId))
        throw new Error(`Codex thread ${input.threadId} is already open`)
      const assertOpen = closeGuard(input.threadId)
      return onServer(input.threadId, async (server) => {
        assertOpen()
        const thread = register(input.threadId, input.cwd, input.selection, input.resumeId, server)
        try {
          await resumeOnServer(thread, server)
          assertOpen()
        } catch (error) {
          forget(thread)
          throw error
        }
        if (input.text !== undefined && !input.deferTurn)
          await runTurn(thread, codexInput(input.text, input.attachments), input.selection, input)
        assertOpen()
        return { resumeId: thread.codexId }
      })
    },

    async sendTurn(input) {
      const assertOpen = closeGuard(input.threadId)
      const thread = openThread(input.threadId)
      thread.selection = input.selection
      if (thread.server.dead) {
        try {
          await reattach(thread)
        } catch (error) {
          assertOpen()
          emit(thread, thread.mapper.beginRun(randomUUID()))
          thread.runActive = true
          failRun(thread, errorFailure(error))
          return
        }
      }
      await runTurn(thread, codexInput(input.text, input.attachments), input.selection, input)
      assertOpen()
    },

    async steer(threadId, text, attachments) {
      const thread = openThread(threadId)
      if (thread.turnId === undefined)
        throw new Error(`Codex thread ${threadId} has no active turn`)
      await call(thread.server, "turn/steer", {
        threadId: thread.codexId,
        input: codexInput(text, attachments),
        expectedTurnId: thread.turnId,
      })
    },

    async compact(threadId) {
      const thread = openThread(threadId)
      await call(thread.server, "thread/compact/start", { threadId: thread.codexId })
    },

    async interrupt(threadId) {
      const thread = openThread(threadId)
      broker.cancelThread(threadId)
      if (thread.turnId === undefined || thread.server.dead) return
      await call(thread.server, "turn/interrupt", {
        threadId: thread.codexId,
        turnId: thread.turnId,
      })
    },

    async respond(threadId, requestId, response) {
      broker.respond(requestId, response, { threadId })
    },

    async close(threadId) {
      closes.set(threadId, (closes.get(threadId) ?? 0) + 1)
      const thread = threads.get(threadId)
      if (thread !== undefined) {
        broker.cancelThread(threadId)
        forget(thread)
        for (const server of servers) {
          const attached = server === thread.server
          let leaves = attached
          for (const opening of server.opening) {
            if (opening.threadId !== threadId) continue
            server.opening.delete(opening)
            leaves = true
          }
          if (leaves && !inUse(server)) retire(server, "no thread remains on the server")
          else if (attached && thread.runActive) abandonTurn(thread)
        }
      }
      hub.end(threadId)
    },

    events(threadId): ProviderEventStream {
      return hub.subscribe(threadId)
    },

    async dispose() {
      disposed = true
      broker.expire({ provider: "codex" })
      for (const threadId of threads.keys()) hub.end(threadId)
      threads.clear()
      byCodexId.clear()
      const pending = [...servers]
      for (const server of pending) retire(server, "adapter disposed")
      await Promise.all(pending.map((server) => waitForExit(server.connection, EXIT_WAIT_MS)))
    },
  }
}
