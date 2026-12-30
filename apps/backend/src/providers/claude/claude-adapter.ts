import { randomUUID } from "node:crypto"
import type { ModelSelection } from "@aivora/contracts"
import type {
  Options,
  PermissionMode,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import type { AgentTools } from "../../agent-tools/agent-tools.ts"
import {
  type ProviderAdapter,
  ProviderEventHub,
  type ProviderEventStream,
  type ThreadHandle,
  type ThreadResume,
  type ThreadStart,
  type TurnInput,
} from "../adapter.ts"
import { claudeContent } from "../attachments.ts"
import { RequestBroker } from "../request-broker.ts"
import {
  createProviderSettingsStore,
  type ProviderSettingsSource,
  providerDisabledMessage,
} from "../settings-store.ts"
import { ClaudeEventMapper, sanitizeFailureMessage, sessionNotFound } from "./claude-events.ts"
import { ClaudeMemory } from "./claude-memory.ts"
import {
  type ClaudeCatalogEntry,
  type ClaudeSessionTarget,
  claudeExecutable,
  claudeExtraArgs,
  claudePromptText,
  compileClaudeOptions,
  resolveClaudeModel,
} from "./claude-options.ts"
import {
  type ClaudePermissionSupport,
  ClaudePermissions,
  type ClaudePolicy,
  claudePermissionMode,
} from "./claude-permissions.ts"
import { type ClaudeProcess, createWindowsClaudeProcess } from "./claude-process.ts"
import {
  ClaudeResumeDialog,
  type IdleCompaction,
  RESUME_DIALOG_KIND,
} from "./claude-resume-dialog.ts"
import { claudeToolServer } from "./claude-tool-server.ts"

export interface ClaudeQueryParams {
  readonly prompt: AsyncIterable<SDKUserMessage>
  readonly options: Options
}

export type ClaudeQuery = AsyncIterable<SDKMessage> &
  Pick<Query, "interrupt" | "close" | "initializationResult" | "setPermissionMode"> &
  Partial<Pick<Query, "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET">>

export type ClaudeQueryFn = (params: ClaudeQueryParams) => ClaudeQuery

export interface ClaudeDeps {
  readonly query?: ClaudeQueryFn
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly catalog?: readonly ClaudeCatalogEntry[]
  readonly contextWindowTokens?: (slug: string) => number | undefined
  readonly broker?: RequestBroker
  readonly settings?: ProviderSettingsSource
  readonly instanceId?: string
  readonly permissionSupport?: ClaudePermissionSupport
  readonly idleCompaction?: () => IdleCompaction
  readonly disableIdleCompaction?: () => void
  readonly tools?: AgentTools
}

export const INTERRUPT_SETTLE_MS = 5_000
const INTERRUPT_POLL_MS = 25

export const DEFAULT_CLAUDE_POLICY: ClaudePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
}

export function detectPermissionSupport(
  env: Readonly<Record<string, string | undefined>>,
): ClaudePermissionSupport {
  const root = typeof process.getuid === "function" && process.getuid() === 0
  return { bypass: !root || env.IS_SANDBOX === "1", auto: true }
}

function policyOf(
  input: {
    readonly runtimeMode?: ClaudePolicy["runtimeMode"]
    readonly interactionMode?: ClaudePolicy["interactionMode"]
  },
  fallback: ClaudePolicy,
): ClaudePolicy {
  return {
    runtimeMode: input.runtimeMode ?? fallback.runtimeMode,
    interactionMode: input.interactionMode ?? fallback.interactionMode,
  }
}

export class ClaudeInput implements AsyncIterable<SDKUserMessage> {
  readonly #buffer: SDKUserMessage[] = []
  readonly #waiters: ((result: IteratorResult<SDKUserMessage>) => void)[] = []
  #ended = false

  push(content: SDKUserMessage["message"]["content"], uuid?: SDKUserMessage["uuid"]): void {
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      ...(uuid === undefined ? {} : { uuid }),
    }
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: message, done: false })
    else this.#buffer.push(message)
  }

  end(): void {
    this.#ended = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const message = this.#buffer.shift()
        if (message !== undefined) return Promise.resolve({ value: message, done: false })
        if (this.#ended) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
      return: () => {
        this.end()
        return Promise.resolve({ value: undefined, done: true })
      },
    }
  }
}

export async function loadClaudeQuery(deps: ClaudeDeps): Promise<ClaudeQueryFn> {
  if (deps.query) return deps.query
  const sdk = await import("@anthropic-ai/claude-agent-sdk")
  return (params) => sdk.query(params)
}

interface ClaudeThread {
  readonly cwd: string
  readonly selection: ModelSelection
  readonly canBypass: boolean
  readonly instructions: string | undefined
  resumable: boolean
  readonly query: ClaudeQuery
  readonly input: ClaudeInput
  readonly mapper: ClaudeEventMapper
  readonly memory: ClaudeMemory
  readonly resumeId: string
  readonly done: Promise<void>
  closing: boolean
  policy: ClaudePolicy
  mode: PermissionMode
  pendingPolicy: ClaudePolicy | undefined
  notice: string | undefined
  backgroundWork: boolean
  readonly process: ClaudeProcess | undefined
}

function runsBackgroundWork(message: unknown): boolean | undefined {
  const fields = message as { subtype?: unknown; tasks?: readonly { ambient?: boolean }[] }
  if (fields.subtype !== "background_tasks_changed" || !Array.isArray(fields.tasks))
    return undefined
  return fields.tasks.some((task) => task?.ambient !== true)
}

export function createClaudeAdapter(deps: ClaudeDeps = {}): ProviderAdapter {
  const env = deps.env ?? process.env
  const hub = new ProviderEventHub()
  const threads = new Map<string, ClaudeThread>()
  const died = new Map<string, ClaudeThread>()
  const closes = new Map<string, number>()
  const backgroundListeners = new Map<string, () => void>()
  const broker = deps.broker ?? new RequestBroker()
  const settings = deps.settings ?? createProviderSettingsStore()
  const support = deps.permissionSupport ?? detectPermissionSupport(env)

  function transportFailure(thread: ClaudeThread, threadId: string, message: string): void {
    const failure = sessionNotFound(message) ?? {
      class: "transport_error",
      message: sanitizeFailureMessage(
        `Claude Code se cerró antes de terminar. Envía el mensaje otra vez para continuar.${message === "" ? "" : ` (${message})`}`,
      ),
      retryable: true,
    }
    for (const event of thread.mapper.failRun(failure)) {
      hub.emit(threadId, event)
    }
  }

  function setBackgroundWork(threadId: string, thread: ClaudeThread, running: boolean): void {
    if (thread.backgroundWork === running) return
    thread.backgroundWork = running
    backgroundListeners.get(threadId)?.()
  }

  async function pump(threadId: string, thread: ClaudeThread): Promise<void> {
    try {
      for await (const message of thread.query) {
        if (thread.mapper.activeRun !== undefined) thread.resumable = true
        setBackgroundWork(threadId, thread, runsBackgroundWork(message) ?? thread.backgroundWork)
        for (const event of thread.mapper.map(message)) hub.emit(threadId, event)
      }
      if (!thread.closing) transportFailure(thread, threadId, "")
    } catch (error) {
      if (!thread.closing) {
        const message = error instanceof Error ? error.message : String(error)
        const stderr = thread.process?.stderr() ?? ""
        transportFailure(thread, threadId, stderr === "" ? message : `${message}\n${stderr}`)
      }
    } finally {
      broker.expire({ threadId })
      thread.input.end()
      thread.query.close()
      if (threads.get(threadId) === thread) {
        threads.delete(threadId)
        if (!thread.closing) died.set(threadId, thread)
      }
      setBackgroundWork(threadId, thread, false)
    }
  }

  function closeGuard(threadId: string): () => void {
    const count = closes.get(threadId) ?? 0
    return () => {
      if ((closes.get(threadId) ?? 0) !== count) {
        throw new Error(`Claude thread ${threadId} was closed while it was starting`)
      }
    }
  }

  async function end(thread: ClaudeThread): Promise<void> {
    thread.closing = true
    const working = thread.backgroundWork || thread.mapper.activeRun !== undefined
    try {
      if (working) await thread.process?.stop()
    } finally {
      thread.input.end()
      thread.query.close()
      await thread.done
    }
    await thread.process?.exited()
  }

  async function open(
    threadId: string,
    cwd: string,
    selection: ModelSelection,
    session: ClaudeSessionTarget,
    resumeId: string,
    policy: ClaudePolicy,
    instructions: string | undefined,
  ): Promise<ThreadHandle> {
    if (threads.has(threadId)) throw new Error(`Claude thread ${threadId} is already open`)
    const config = settings.runtime(deps.instanceId ?? "claude", env)
    if (!config.enabled) throw new Error(providerDisabledMessage(config.displayName))
    const assertOpen = closeGuard(threadId)
    const queryFn = await loadClaudeQuery(deps)
    assertOpen()
    const input = new ClaudeInput()
    const executable = claudeExecutable(config.command, config.env)
    const options = compileClaudeOptions({
      selection,
      cwd,
      env: config.env,
      session,
      ...(executable === undefined ? {} : { executable }),
      extraArgs: claudeExtraArgs(config.launchArgs),
      ...(deps.catalog ? { catalog: deps.catalog } : {}),
      ...(instructions === undefined ? {} : { instructions }),
      ...(deps.tools === undefined ? {} : { toolServer: claudeToolServer(deps.tools, threadId) }),
      ownMemory: deps.tools?.ownsMemory === true,
    })
    const memory = new ClaudeMemory()
    options.hooks = memory.hooks()
    const mapper = new ClaudeEventMapper(
      undefined,
      deps.contextWindowTokens?.(resolveClaudeModel(selection.model, deps.catalog ?? [])),
    )
    const context = {
      threadId,
      provider: "claude" as const,
      broker,
      emit: (body: Parameters<typeof hub.emit>[1]) => hub.emit(threadId, body),
      itemBase: (id: string) => mapper.itemBase(id),
    }
    const permissions = new ClaudePermissions({
      ...context,
      policy: () => threads.get(threadId)?.policy ?? policy,
      support: () => support,
    })
    const dialog = new ClaudeResumeDialog({
      ...context,
      idleCompaction: () => deps.idleCompaction?.() ?? "ask",
      disableIdleCompaction: () => deps.disableIdleCompaction?.(),
    })
    const compiled = claudePermissionMode(policy, support)
    options.permissionMode = compiled.mode
    if (compiled.allowDangerouslySkipPermissions) options.allowDangerouslySkipPermissions = true
    options.canUseTool = permissions.canUseTool
    options.onUserDialog = dialog.onUserDialog
    options.supportedDialogKinds = [RESUME_DIALOG_KIND]
    const claudeProcess = process.platform === "win32" ? createWindowsClaudeProcess() : undefined
    if (claudeProcess !== undefined) options.spawnClaudeCodeProcess = claudeProcess.spawn
    const query = queryFn({ prompt: input, options })
    let finish: () => void = () => undefined
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const thread: ClaudeThread = {
      cwd,
      selection,
      canBypass: compiled.allowDangerouslySkipPermissions,
      instructions,
      resumable: "resume" in session,
      query,
      input,
      mapper,
      memory,
      resumeId,
      done,
      closing: false,
      policy,
      mode: compiled.mode,
      pendingPolicy: undefined,
      notice: compiled.notice,
      backgroundWork: false,
      process: claudeProcess,
    }
    died.delete(threadId)
    threads.set(threadId, thread)
    void pump(threadId, thread).finally(finish)
    return { resumeId }
  }

  function requireThread(threadId: string): ClaudeThread {
    const thread = threads.get(threadId)
    if (thread === undefined) throw new Error(`Claude thread ${threadId} is not open`)
    return thread
  }

  async function reopen(
    threadId: string,
    thread: ClaudeThread,
    policy: ClaudePolicy,
    instructions: string | undefined,
  ): Promise<ClaudeThread> {
    const assertOpen = closeGuard(threadId)
    await end(thread)
    assertOpen()
    await open(
      threadId,
      thread.cwd,
      thread.selection,
      thread.resumable ? { resume: thread.resumeId } : { sessionId: thread.resumeId },
      thread.resumeId,
      policy,
      instructions,
    )
    return requireThread(threadId)
  }

  async function applyPolicy(
    threadId: string,
    thread: ClaudeThread,
    policy: ClaudePolicy,
    instructions: string | undefined,
  ): Promise<ClaudeThread> {
    if (thread.mapper.activeRun !== undefined) {
      thread.pendingPolicy = policy
      return thread
    }
    thread.pendingPolicy = undefined
    thread.policy = policy
    const compiled = claudePermissionMode(policy, support)
    const edited = thread.instructions !== instructions && !thread.backgroundWork
    if (edited || (compiled.allowDangerouslySkipPermissions && !thread.canBypass)) {
      return reopen(threadId, thread, policy, instructions)
    }
    if (compiled.notice !== undefined && compiled.mode !== thread.mode)
      thread.notice = compiled.notice
    if (compiled.mode === thread.mode) return thread
    await thread.query.setPermissionMode(compiled.mode)
    thread.mode = compiled.mode
    return thread
  }

  function emitNotice(threadId: string, thread: ClaudeThread, runId: string): void {
    const message = thread.notice
    if (message === undefined) return
    thread.notice = undefined
    const base = thread.mapper.itemBase(`${runId}:permission-notice`)
    hub.emit(threadId, {
      type: "item.upserted",
      item: {
        ...base,
        completedAt: base.updatedAt,
        status: "completed",
        type: "system_notice",
        message,
        level: "warning",
      },
    })
  }

  async function sendTurn(input: TurnInput): Promise<void> {
    const dead = died.get(input.threadId)
    const current = dead ?? requireThread(input.threadId)
    const policy = policyOf(input, current.pendingPolicy ?? current.policy)
    const thread = await (dead === undefined
      ? applyPolicy(input.threadId, current, policy, input.instructions)
      : reopen(input.threadId, dead, policy, input.instructions))
    const runId = randomUUID()
    const promptId = randomUUID()
    for (const event of thread.mapper.beginRun(runId, promptId)) hub.emit(input.threadId, event)
    emitNotice(input.threadId, thread, runId)
    thread.memory.next(input.memory)
    thread.input.push(
      claudeContent(claudePromptText(input.selection, input.text), input.attachments),
      promptId,
    )
  }

  return {
    provider: "claude",
    supportsProviderSwitching: true,
    events: (threadId) => hub.subscribe(threadId) satisfies ProviderEventStream,
    async start(input: ThreadStart) {
      const sessionId = randomUUID()
      const handle = await open(
        input.threadId,
        input.cwd,
        input.selection,
        { sessionId },
        sessionId,
        policyOf(input, DEFAULT_CLAUDE_POLICY),
        input.instructions,
      )
      if (!input.deferTurn) await sendTurn(input)
      return handle
    },
    async resume(input: ThreadResume) {
      const handle = await open(
        input.threadId,
        input.cwd,
        input.selection,
        { resume: input.resumeId },
        input.resumeId,
        policyOf(input, DEFAULT_CLAUDE_POLICY),
        input.instructions,
      )
      if (input.text !== undefined && !input.deferTurn) {
        await sendTurn({
          threadId: input.threadId,
          selection: input.selection,
          text: input.text,
          ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
          ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(input.memory === undefined ? {} : { memory: input.memory }),
        })
      }
      return handle
    },
    sendTurn,
    onBackgroundWork(threadId, listener) {
      backgroundListeners.set(threadId, listener)
    },
    hasBackgroundWork: (threadId) => threads.get(threadId)?.backgroundWork === true,
    async interrupt(threadId) {
      const thread = requireThread(threadId)
      const runId = thread.mapper.activeRun
      thread.mapper.interruptRun()
      broker.cancelThread(threadId)
      if (runId === undefined) {
        await thread.query.interrupt()
        return
      }
      const deadline = Date.now() + INTERRUPT_SETTLE_MS
      void thread.query.interrupt().catch(() => undefined)
      while (thread.mapper.activeRun === runId) {
        if (Date.now() > deadline) {
          await thread.process?.stop()
          thread.query.close()
          await thread.done
          return
        }
        await new Promise((resolve) => setTimeout(resolve, INTERRUPT_POLL_MS))
      }
    },
    async respond(threadId, requestId, response) {
      broker.respond(requestId, response, { threadId })
    },
    async close(threadId) {
      closes.set(threadId, (closes.get(threadId) ?? 0) + 1)
      const thread = threads.get(threadId)
      const listener = backgroundListeners.get(threadId)
      died.delete(threadId)
      try {
        if (thread !== undefined) await end(thread)
      } finally {
        if (backgroundListeners.get(threadId) === listener) backgroundListeners.delete(threadId)
        hub.end(threadId)
      }
    },
  }
}
