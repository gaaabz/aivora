import { randomUUID } from "node:crypto"
import {
  type ApprovalDecision,
  type Client,
  type ContextUsage,
  type HandoffItem,
  type InteractionMode,
  type ItemStatus,
  isTerminalRunStatus,
  MAIN_THREAD_ID,
  type ModelSelection,
  type PromptAttachment,
  type PromptReference,
  type ProviderEvent,
  type ProviderFailure,
  type ProviderId,
  type ProviderRun,
  type RunInterruptRequestItem,
  type RunStatus,
  type RuntimeMode,
  type SessionThreadSummary,
  type TurnItem,
  type UsageLimitWindow,
  type UserInputAnswers,
  type UserInputIntent,
  type UserQuestion,
  usedReferences,
} from "@aivora/contracts"
import { ASK_INSTRUCTIONS } from "../agent-tools/ask-tool.ts"
import { BROWSING_INSTRUCTIONS } from "../agent-tools/browsing-tools.ts"
import { clientContext } from "../clients/client-context.ts"
import type { ConversationMemory } from "../memory/client-memory.ts"
import type { AgentText, ReferenceResolver } from "../mentions/mentions.ts"
import type { ProviderAdapter, ProviderEventBody } from "../providers/adapter.ts"
import { askQuestions } from "../providers/ask-questions.ts"
import { attachmentRefusal } from "../providers/attachments.ts"
import { SESSION_NOT_FOUND } from "../providers/claude/claude-events.ts"
import type { ProviderInstanceDescriptor } from "../providers/instance-registry.ts"
import { type RequestBroker, RequestError } from "../providers/request-broker.ts"
import { EVENT_WINDOW, EventLog, type EventSink, type SessionSnapshot } from "./event-log.ts"
import { HandoffBudgetError, handoffBudget, selectHistory, utf8Bytes } from "./handoff-budget.ts"
import {
  armRecovery,
  BACKGROUND_DEST_MESSAGE,
  BACKGROUND_SOURCE_MESSAGE,
  beginDelivery,
  completeDeferred,
  completeDelivery,
  deferDelivery,
  emptyDelivery,
  filterUndelivered,
  type HandoffDeliveryRecord,
  isMethodNotFound,
  isSlashCommandMessage,
  markPendingUncertain,
  prepareMessage,
  resetDelivery,
  rollbackDelivery,
  UNCERTAIN_MESSAGE,
  withInlineContext,
} from "./handoff-delivery.ts"
import {
  coveredRuns,
  type HandoffCoverage,
  type HandoffSourceRun,
  historicalMessage,
  historicalMessages,
  isHandoffSourceRun,
  renderContext,
} from "./handoff-history.ts"
import type { SessionAdapterResolver } from "./instance-adapters.ts"
import {
  type HandoffRunRecord,
  type QueuedTurn,
  type SessionHistory,
  type StateStore,
  trimRunHistory,
} from "./state-store.ts"

export const INTERRUPT_TIMEOUT_MS = 10_000
export const HISTORY_SAVE_MS = 2_000
const TITLE_LENGTH = 120
export const SAVE_FAILED_MESSAGE =
  "No se pudo guardar la conversación en el disco, así que el mensaje no se envió. Revisa el espacio y los permisos, y vuelve a intentarlo."
export const STOP_UNCONFIRMED_MESSAGE =
  "No se pudo confirmar que terminaran todos los procesos del proveedor. Puede quedar algún comando en marcha: revísalo en el Administrador de tareas."

export const UNKNOWN_CLIENT_MESSAGE =
  "El cliente de esta conversación ya no existe, así que el mensaje no se envió."
export const CLIENT_FIXED_MESSAGE =
  "El cliente de una conversación no se puede cambiar. Abre una conversación nueva para otro cliente."

export type RefusalCode =
  | "run_not_found"
  | "nothing_to_stop"
  | "steer_unsupported"
  | "run_not_queued"
  | "already_resolved"
  | "request_not_live"
  | "invalid_response"
  | "no_session_running"
  | "validation_error"

export interface Refusal {
  readonly ok: false
  readonly code: RefusalCode
  readonly message: string
}

export type Result<T = Record<never, never>> = ({ readonly ok: true } & T) | Refusal

export interface PromptInput {
  readonly text: string
  readonly selection?: ModelSelection
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
  readonly dispatch?: "queue" | "steer"
  readonly attachments?: readonly PromptAttachment[]
  readonly clientId?: string
  readonly references?: readonly PromptReference[]
}

export interface PromptAccepted {
  readonly runId: string
  readonly status: RunStatus
  readonly stopReason: "accepted" | "queued" | "steered"
  readonly queuePosition?: number
}

export type RespondInput =
  | { readonly decision: ApprovalDecision; readonly feedback?: string }
  | { readonly answers: UserInputAnswers }

export interface Timers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface OrchestratorOptions {
  readonly adapters: Partial<Record<string, ProviderAdapter>> | SessionAdapterResolver
  readonly broker: RequestBroker
  readonly store: StateStore
  readonly cwd: string
  readonly threadId?: string
  readonly onChange?: () => void
  readonly onLimits?: (instanceId: string, limits: readonly UsageLimitWindow[]) => void
  readonly cancelTools?: (threadId: string) => void
  readonly eventWindow?: number
  readonly timers?: Timers
  readonly instances?: (instanceId: string) => ProviderInstanceDescriptor | undefined
  readonly client?: (clientId: string) => Client | undefined
  readonly contextWindowTokens?: (selection: ModelSelection) => number | undefined
  readonly env?: Record<string, string | undefined>
  readonly brand?: (clientId: string) => Record<string, unknown> | undefined
  readonly memory?: ConversationMemory
  readonly references?: ReferenceResolver
}

interface PreparedHandoff {
  readonly itemId: string
  readonly contextHandoffId: string
  readonly strategy: HandoffCoverage["strategy"]
  readonly fromProviderIds: ProviderId[]
  readonly fromSelections: ModelSelection[]
  readonly toProviderId: ProviderId
  readonly toModel: ModelSelection
  readonly contextText: string
  readonly coverageText: string
  readonly blocks: readonly { readonly role: "user" | "assistant"; readonly text: string }[]
  readonly selectedIds: string[]
  readonly omittedIds: string[]
  readonly destKey: string
  readonly coveredTo: number
  readonly forceNewThread: boolean
}

type HandoffPreparation =
  | { readonly kind: "none" }
  | { readonly kind: "ready"; readonly plan: PreparedHandoff }
  | {
      readonly kind: "fail"
      readonly message: string
      readonly item: Omit<
        PreparedHandoff,
        "contextText" | "coverageText" | "blocks" | "selectedIds" | "omittedIds"
      >
    }

class HandoffRunError extends Error {}

interface RunRecord {
  readonly id: string
  status: RunStatus
  adapter?: ProviderAdapter
  instanceId?: string
  turnCounted?: boolean
  ready: Promise<void>
  steers: number
  interrupt?: { item: RunInterruptRequestItem; timer: unknown }
  forcing?: Promise<void>
  opening?: boolean
  ordinal?: number
  destKey?: string
  handoff?: PreparedHandoff
  handoffItem?: HandoffItem
}

function instanceIdOf(selection: ModelSelection): string {
  return selection.instanceId ?? selection.provider
}

interface OpenThread {
  readonly adapter: ProviderAdapter
  readonly selection: ModelSelection
}

const DEFAULT_TIMERS: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

const WORKING_MESSAGE =
  "El agente está trabajando en esta conversación. Espera a que termine o detenlo."
const NO_REFERENCES_MESSAGE = "Esta conversación no puede usar referencias a archivos ni skills."
const NOT_SAVED_MESSAGE = "No se pudo guardar el cambio. Inténtalo de nuevo."
const NOT_DELETED_MESSAGE = "No se pudo eliminar la conversación. Inténtalo de nuevo."
const DISCARDED_MESSAGE = "Esta conversación se eliminó."

function refuse(code: RefusalCode, message: string): Refusal {
  return { ok: false, code, message }
}

function effortOf(selection: ModelSelection): string | boolean | undefined {
  return selection.options.find((option) => option.id === "effort")?.value
}

function sameSelection(a: ModelSelection, b: ModelSelection): boolean {
  return (
    JSON.stringify([a.provider, instanceIdOf(a), a.model, a.options]) ===
    JSON.stringify([b.provider, instanceIdOf(b), b.model, b.options])
  )
}

function failureOf(error: unknown): ProviderFailure {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof HandoffRunError) {
    return { class: "provider_error", message: message.slice(0, 500), retryable: true }
  }
  return { class: "provider_error", message: message.slice(0, 500) }
}

const OPEN_ITEMS: ReadonlySet<ItemStatus> = new Set(["pending", "running", "waiting"])

function endedHistory(history: SessionHistory, queued: ReadonlySet<string>): SessionHistory {
  const ended = (runId: string) => !queued.has(runId)
  return {
    runs: history.runs.map((run) =>
      ended(run.id) && !isTerminalRunStatus(run.status) ? { ...run, status: "interrupted" } : run,
    ),
    items: history.items.map((item) => {
      if (!ended(item.runId) || !OPEN_ITEMS.has(item.status)) return item
      const closed = { ...item, status: "cancelled" as const, completedAt: item.updatedAt }
      if (closed.type === "assistant_message" || closed.type === "reasoning") {
        return { ...closed, streaming: false }
      }
      return closed.type === "approval_request" ? { ...closed, live: false } : closed
    }),
  }
}

function usedProvidersOf(
  runs: readonly ProviderRun[],
  entries: readonly HandoffRunRecord[],
): Set<ProviderId> {
  const byId = new Map(entries.map((entry) => [entry.runId, entry]))
  const known = new Set(runs.map((run) => run.id))
  const used = new Set<ProviderId>()
  for (const entry of entries) {
    if (entry.started && !known.has(entry.runId)) used.add(entry.providerId)
  }
  for (const run of runs) {
    const entry = byId.get(run.id)
    const started = entry?.started ?? (run.status !== "queued" && run.status !== "cancelled")
    const providerId = run.providerId ?? entry?.providerId
    if (started && providerId !== undefined) used.add(providerId)
  }
  return used
}

export class SessionOrchestrator {
  readonly #adapters: Partial<Record<string, ProviderAdapter>> | SessionAdapterResolver
  readonly #instances: ((instanceId: string) => ProviderInstanceDescriptor | undefined) | undefined
  readonly #client: ((clientId: string) => Client | undefined) | undefined
  readonly #brand: ((clientId: string) => Record<string, unknown> | undefined) | undefined
  readonly #broker: RequestBroker
  readonly #store: StateStore
  readonly #cwd: string
  readonly #threadId: string
  readonly #onChange: (() => void) | undefined
  readonly #onLimits: OrchestratorOptions["onLimits"]
  readonly #cancelTools: ((threadId: string) => void) | undefined
  readonly #timers: Timers
  readonly #log: EventLog
  readonly #runs = new Map<string, RunRecord>()
  readonly #adapterRuns = new Map<string, string>()
  readonly #ordinals = new Map<string, number>()
  readonly #pending = new Map<string, TurnItem>()
  readonly #usageByKey = new Map<string, ContextUsage>()
  readonly #contextWindowTokens: ((selection: ModelSelection) => number | undefined) | undefined
  readonly #env: Record<string, string | undefined> | undefined
  readonly #memory: ConversationMemory | undefined
  readonly #references: ReferenceResolver | undefined
  #active: RunRecord | undefined
  #lastRunId: string | undefined
  #open: OpenThread | undefined
  #nextOrdinal = 0
  #lastStatus: RunStatus = "completed"
  readonly #usedProviders: Set<ProviderId>
  readonly #storedRunAt: string | undefined
  #closing: Promise<boolean> | undefined
  #closed = false
  #discarded = false
  #historyTimer: ReturnType<typeof setTimeout> | undefined

  constructor(options: OrchestratorOptions) {
    this.#adapters = options.adapters
    this.#instances = options.instances
    this.#client = options.client
    this.#brand = options.brand
    this.#broker = options.broker
    this.#store = options.store
    this.#cwd = options.cwd
    this.#threadId = options.threadId ?? MAIN_THREAD_ID
    this.#onChange = options.onChange
    this.#onLimits = options.onLimits
    this.#cancelTools = options.cancelTools
    this.#contextWindowTokens = options.contextWindowTokens
    this.#env = options.env
    this.#memory = options.memory
    this.#references = options.references
    this.#timers = options.timers ?? DEFAULT_TIMERS
    const thread = this.#store.state.thread
    const window = options.eventWindow ?? EVENT_WINDOW
    const history = endedHistory(
      this.#store.history,
      new Set(thread.queue.map((turn) => turn.runId)),
    )
    this.#usedProviders = usedProvidersOf(history.runs, thread.runHistory ?? [])
    this.#storedRunAt = history.runs.findLast((run) => Date.parse(run.updatedAt) > 0)?.updatedAt
    const restored = thread.cursor > 0 || history.runs.length > 0
    this.#log = new EventLog({ window, seq: restored ? thread.cursor + window : 0, ...history })
    for (const item of history.items) {
      this.#ordinals.set(item.id, item.ordinal)
      this.#nextOrdinal = Math.max(this.#nextOrdinal, item.ordinal)
    }
    this.#lastStatus =
      history.runs.findLast((run) => run.status !== "queued")?.status ?? "completed"
    const oldest = history.items.find((item) => item.type === "user_message")
    if (oldest?.type === "user_message") this.#touch(oldest.text)
    this.#recover()
  }

  #adapterForInstance(instanceId: string, provider: ProviderId): ProviderAdapter | undefined {
    const adapters = this.#adapters as SessionAdapterResolver &
      Partial<Record<string, ProviderAdapter>>
    if (typeof adapters.resolve === "function") {
      return adapters.resolve(instanceId) ?? adapters[provider]
    }
    return adapters[instanceId] ?? adapters[provider]
  }

  #resolver(): SessionAdapterResolver | undefined {
    const adapters = this.#adapters as SessionAdapterResolver
    return typeof adapters.resolve === "function" &&
      typeof adapters.beginTurn === "function" &&
      typeof adapters.endTurn === "function"
      ? adapters
      : undefined
  }

  #descriptor(instanceId: string, provider: ProviderId): ProviderInstanceDescriptor {
    const known = this.#instances?.(instanceId)
    if (known !== undefined) return known
    return {
      instanceId,
      driver: provider as "claude" | "codex",
      displayName: provider,
      enabled: this.#instances === undefined,
      isDefault: instanceId === provider,
      continuationKey: `${provider}:instance:${instanceId}`,
    }
  }

  #validateSelection(
    selection: ModelSelection,
  ): { ok: true; instanceId: string; descriptor: ProviderInstanceDescriptor } | Refusal {
    const instanceId = instanceIdOf(selection)
    if (this.#instances !== undefined) {
      const descriptor = this.#instances(instanceId)
      if (descriptor === undefined) {
        return refuse("validation_error", `La instancia de proveedor '${instanceId}' no existe.`)
      }
      if (descriptor.driver !== selection.provider) {
        return refuse(
          "validation_error",
          `La instancia de proveedor '${instanceId}' no corresponde al proveedor '${selection.provider}'.`,
        )
      }
      if (!descriptor.enabled) {
        return refuse(
          "validation_error",
          `${descriptor.displayName} está desactivado en los ajustes de Aivora.`,
        )
      }
      return { ok: true, instanceId, descriptor }
    }
    return { ok: true, instanceId, descriptor: this.#descriptor(instanceId, selection.provider) }
  }

  #continuationKeyOf(instanceId: string, provider: ProviderId): string {
    return this.#instances?.(instanceId)?.continuationKey ?? `${provider}:instance:${instanceId}`
  }

  snapshot(): SessionSnapshot {
    return this.#withRunProviders(this.#log.snapshot())
  }

  summary(): SessionThreadSummary | undefined {
    const thread = this.#store.state.thread
    if (thread.title === undefined) return undefined
    return {
      id: this.#threadId,
      title: thread.title,
      status: this.#active?.status ?? (thread.queue.length > 0 ? "queued" : this.#lastStatus),
      providerId: thread.selection.provider,
      instanceId: instanceIdOf(thread.selection),
      updatedAt: thread.updatedAt ?? this.#storedRunAt ?? null,
      ...(this.#usedProviders.size === 0 ? {} : { usedProviderIds: [...this.#usedProviders] }),
      ...(this.#hasBackgroundWork() ? { backgroundWork: true } : {}),
      ...(thread.clientId === undefined ? {} : { clientId: thread.clientId }),
      ...(thread.archivedAt === undefined ? {} : { archivedAt: thread.archivedAt }),
    }
  }

  setArchived(archived: boolean): Result {
    if (archived && this.#working()) return refuse("validation_error", WORKING_MESSAGE)
    const thread = this.#store.state.thread
    const previous = thread.archivedAt
    if (archived) thread.archivedAt = previous ?? this.#now()
    else delete thread.archivedAt
    if (!this.#save()) {
      if (previous === undefined) delete thread.archivedAt
      else thread.archivedAt = previous
      return refuse("validation_error", NOT_SAVED_MESSAGE)
    }
    this.#onChange?.()
    return { ok: true }
  }

  readImage(id: string): Buffer | undefined {
    return this.#store.readImage(id)
  }

  get discarded(): boolean {
    return this.#discarded
  }

  async discard(): Promise<Result> {
    if (this.#working()) return refuse("validation_error", WORKING_MESSAGE)
    const closing = this.close()
    this.#discarded = true
    await closing
    return this.#store.erase() ? { ok: true } : refuse("validation_error", NOT_DELETED_MESSAGE)
  }

  #working(): boolean {
    const { queue, queueHeld } = this.#store.state.thread
    return (
      this.#active !== undefined || (queue.length > 0 && !queueHeld) || this.#hasBackgroundWork()
    )
  }

  activeRunId(): string | undefined {
    return this.#active?.id
  }

  release(idleSince: number): void {
    const open = this.#open
    if (open === undefined || this.#active !== undefined) return
    if (Date.parse(this.#store.state.thread.updatedAt ?? "") > idleSince) return
    if (this.#hasBackgroundWork()) return
    void this.#closeThread()
  }

  #touch(text: string, at?: string): void {
    const thread = this.#store.state.thread
    const title = text.replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH)
    if (title !== "") thread.title ??= title
    if (at !== undefined) thread.updatedAt = at
  }

  #clientRefusal(requested: string | undefined): Refusal | undefined {
    const thread = this.#store.state.thread
    if (requested !== undefined && this.#started() && requested !== thread.clientId) {
      return refuse("validation_error", CLIENT_FIXED_MESSAGE)
    }
    const clientId = thread.clientId ?? requested
    return clientId === undefined || this.#client?.(clientId) !== undefined
      ? undefined
      : refuse("validation_error", UNKNOWN_CLIENT_MESSAGE)
  }

  #started(): boolean {
    const thread = this.#store.state.thread
    return thread.title !== undefined || thread.resumeId !== undefined
  }

  #clientInstructions(): string {
    const { clientId } = this.#store.state.thread
    const memory = this.#memory?.instructions()
    const common = [
      ASK_INSTRUCTIONS,
      BROWSING_INSTRUCTIONS,
      ...(memory === undefined ? [] : [memory]),
    ]
    if (clientId === undefined) return common.join("\n\n")
    const client = this.#client?.(clientId)
    if (client === undefined) throw new Error(UNKNOWN_CLIENT_MESSAGE)
    return [clientContext(client, this.#brand?.(clientId)), ...common].join("\n\n")
  }

  async #agentText(
    text: string,
    references: readonly PromptReference[],
    provider: ProviderId,
    { steer = false, clientId = this.#store.state.thread.clientId } = {},
  ): Promise<AgentText> {
    if (this.#references === undefined) return { ok: false, message: NO_REFERENCES_MESSAGE }
    return this.#references(text, references, { provider, clientId, steer })
  }

  async #recall(
    run: RunRecord,
    text: string,
    slash: boolean,
  ): Promise<{ readonly memory?: string }> {
    if (this.#memory === undefined) return {}
    const { clientId } = this.#store.state.thread
    const { context, notice } = await this.#memory.recall(clientId, text, slash)
    this.#assertLive(run)
    if (notice !== undefined) {
      this.#upsert({
        ...this.#base(run.id, `${run.id}:memory`, "completed"),
        type: "system_notice",
        message: notice,
        level: "info",
      })
    }
    return context === undefined ? {} : { memory: context }
  }

  follow(cursor: number | undefined, sink: EventSink): () => void {
    return this.#log.follow(cursor, {
      event: (event) => sink.event(event),
      snapshot: (snapshot) => sink.snapshot(this.#withRunProviders(snapshot)),
    })
  }

  async prompt(input: PromptInput): Promise<Result<PromptAccepted>> {
    const thread = this.#store.state.thread
    const references = usedReferences(input.text, input.references ?? [])
    if (references.length > 0 && (this.#active === undefined || input.dispatch !== "steer")) {
      const checked = await this.#agentText(
        input.text,
        references,
        (input.selection ?? thread.selection).provider,
        { clientId: thread.clientId ?? input.clientId },
      )
      if (!checked.ok) return refuse("validation_error", checked.message)
    }
    if (this.#discarded) return refuse("no_session_running", DISCARDED_MESSAGE)
    const selection = input.selection ?? thread.selection
    const validated = this.#validateSelection(selection)
    if (!validated.ok) return validated
    if (this.#adapterForInstance(validated.instanceId, selection.provider) === undefined) {
      return refuse("no_session_running", `provider ${selection.provider} is not available`)
    }
    const clientRefusal = this.#clientRefusal(input.clientId)
    if (clientRefusal !== undefined) return clientRefusal
    const active = this.#active
    if (active !== undefined && input.dispatch === "steer") {
      return this.#steer(active, input.text, "steer", input.attachments, references)
    }
    const refusal = attachmentRefusal(selection.provider, input.attachments ?? [])
    if (refusal !== undefined) return refuse("validation_error", refusal)
    if (active === undefined && thread.resumeId !== undefined) {
      const destKey = this.#continuationKeyOf(validated.instanceId, selection.provider)
      const previousInstanceId = thread.instanceId ?? thread.provider
      const previousKey = this.#continuationKeyOf(previousInstanceId, thread.provider)
      if (destKey !== previousKey) {
        const previousAdapter = this.#adapterForInstance(previousInstanceId, thread.provider)
        if (previousAdapter?.hasBackgroundWork?.(this.#threadId) === true) {
          return refuse("validation_error", BACKGROUND_SOURCE_MESSAGE)
        }
      }
    }
    if (input.clientId !== undefined) thread.clientId = input.clientId
    delete thread.archivedAt
    const attached = (input.attachments?.length ?? 0) > 0
    const turn: QueuedTurn = {
      runId: randomUUID(),
      text: input.text,
      ...(input.selection === undefined && !attached ? {} : { selection }),
      ...(attached ? { attachments: input.attachments } : {}),
      ...(references.length === 0 ? {} : { references }),
      ...(input.runtimeMode === undefined ? {} : { runtimeMode: input.runtimeMode }),
      ...(input.interactionMode === undefined ? {} : { interactionMode: input.interactionMode }),
    }
    if (active === undefined) {
      thread.queueHeld = false
      void this.#begin(turn, "turn_start")
      return { ok: true, runId: turn.runId, status: "starting", stopReason: "accepted" }
    }
    thread.queue.push(turn)
    this.#runs.set(turn.runId, this.#record(turn.runId, "queued"))
    this.#showQueued(turn, thread.queue.length)
    this.#save()
    return {
      ok: true,
      runId: turn.runId,
      status: "queued",
      stopReason: "queued",
      queuePosition: thread.queue.length,
    }
  }

  async interrupt(): Promise<Result<{ runId: string }>> {
    const run = this.#active
    if (run === undefined) return this.#stopBackgroundWork()
    this.#cancelTools?.(this.#threadId)
    if (run.interrupt === undefined) {
      const item = this.#interruptRequest(run)
      run.interrupt = {
        item,
        timer: this.#timers.set(() => this.#markUnresponsive(run), INTERRUPT_TIMEOUT_MS),
      }
      this.#upsert(item)
      if (run.opening === true) {
        run.forcing ??= this.#force(run)
        return { ok: true, runId: run.id }
      }
      void run.ready
        .then(() => this.#open?.adapter.interrupt(this.#threadId))
        .then(
          () => this.#confirmInterrupt(run),
          () => undefined,
        )
    }
    return { ok: true, runId: run.id }
  }

  async forceStop(): Promise<Result<{ runId: string }>> {
    const run = this.#active
    if (run === undefined) return this.#stopBackgroundWork()
    run.forcing ??= this.#force(run)
    await run.forcing
    return { ok: true, runId: run.id }
  }

  async #stopBackgroundWork(): Promise<Result<{ runId: string }>> {
    if (!this.#hasBackgroundWork()) return refuse("nothing_to_stop", "no run is active")
    const stopped = await this.#closeThread()
    this.#onChange?.()
    if (!stopped) return refuse("validation_error", STOP_UNCONFIRMED_MESSAGE)
    return { ok: true, runId: this.#lastRunId ?? "" }
  }

  #hasBackgroundWork(): boolean {
    return this.#open?.adapter.hasBackgroundWork?.(this.#threadId) === true
  }

  async promote(runId: string): Promise<Result> {
    const found = this.#queued(runId)
    if (!found.ok) return found
    const active = this.#active
    if (active === undefined) return refuse("no_session_running", "no run is active to steer")
    const steered = await this.#steer(
      active,
      found.turn.text,
      "promoted_queued_to_steer",
      found.turn.attachments,
      found.turn.references,
    )
    if (!steered.ok) return steered
    this.#dequeue(found.turn.runId, "cancelled")
    return { ok: true }
  }

  async edit(runId: string, text: string, given: readonly PromptReference[] = []): Promise<Result> {
    const references = usedReferences(text, given)
    if (references.length > 0) {
      const { queue, selection } = this.#store.state.thread
      const turn = queue.find((candidate) => candidate.runId === runId)
      const { provider } = turn?.selection ?? selection
      const checked = await this.#agentText(text, references, provider)
      if (!checked.ok) return refuse("validation_error", checked.message)
    }
    const found = this.#queued(runId)
    if (!found.ok) return found
    found.turn.text = text
    if (references.length === 0) delete found.turn.references
    else found.turn.references = references
    this.#showQueued(found.turn, this.#store.state.thread.queue.indexOf(found.turn) + 1)
    this.#save()
    return { ok: true }
  }

  async cancel(runId: string): Promise<Result> {
    const found = this.#queued(runId)
    if (!found.ok) return found
    this.#dequeue(runId, "cancelled")
    return { ok: true }
  }

  async resume(): Promise<Result> {
    this.#store.state.thread.queueHeld = false
    this.#save()
    this.#drain()
    return { ok: true }
  }

  async respond(requestId: string, response: RespondInput): Promise<Result> {
    const thread = this.#store.state.thread
    const adapter =
      this.#open?.adapter ??
      this.#adapterForInstance(thread.instanceId ?? thread.provider, thread.provider)
    if (adapter === undefined) return refuse("no_session_running", "no provider is available")
    if (
      this.#pending.get(requestId)?.type === "user_input_request" &&
      "decision" in response &&
      response.decision === "cancel"
    ) {
      this.#broker.cancel(requestId)
      return { ok: true }
    }
    try {
      await adapter.respond(this.#threadId, requestId, response)
    } catch (error) {
      if (error instanceof RequestError) return refuse(error.code, error.message)
      throw error
    }
    return { ok: true }
  }

  async ask(
    questions: readonly UserQuestion[],
    signal: AbortSignal,
  ): Promise<UserInputAnswers | null> {
    const run = this.#active
    if (run?.adapter === undefined) return null
    return askQuestions(
      {
        threadId: this.#threadId,
        provider: run.adapter.provider,
        broker: this.#broker,
        emit: (body) => this.#onAdapterEvent({ ...body, seq: 0 } as ProviderEvent),
        itemBase: (id) => this.#base(run.id, `input:${id}`, "waiting"),
      },
      randomUUID(),
      questions,
      signal,
    )
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#cancelTools?.(this.#threadId)
    for (const run of this.#runs.values()) this.#clearInterrupt(run)
    this.#save()
    this.#saveHistory()
    await this.#closeThread()
  }

  #recover(): void {
    const thread = this.#store.state.thread
    const stale =
      thread.activeRunId !== undefined ||
      thread.pendingRequests.length > 0 ||
      thread.queue.length > 0
    if (thread.activeRunId !== undefined) {
      const recovered = this.#record(thread.activeRunId, "interrupted")
      const entry = (thread.runHistory ?? []).find(
        (candidate) => candidate.runId === thread.activeRunId,
      )
      if (entry !== undefined) {
        entry.status = "interrupted"
        recovered.ordinal = entry.ordinal
        recovered.destKey = entry.continuationKey
      }
      this.#runs.set(thread.activeRunId, recovered)
      this.#emitRun(thread.activeRunId, "interrupted")
      thread.activeRunId = undefined
    }
    for (const requestId of thread.pendingRequests) {
      this.#log.append({ type: "request.resolved", requestId, resolution: "expired" })
    }
    thread.pendingRequests = []
    thread.queueHeld = thread.queue.length > 0
    for (const [index, turn] of thread.queue.entries()) {
      this.#runs.set(turn.runId, this.#record(turn.runId, "queued"))
      this.#showQueued(turn, index + 1)
    }
    if (stale) this.#save()
  }

  #record(id: string, status: RunStatus): RunRecord {
    return { id, status, ready: Promise.resolve(), steers: 0 }
  }

  #now(): string {
    return new Date().toISOString()
  }

  #save(): boolean {
    if (this.#discarded) return true
    const thread = this.#store.state.thread
    thread.cursor = this.#log.seq
    thread.pendingRequests = [...this.#pending.keys()]
    return this.#store.save()
  }

  #saveHistory(): void {
    clearTimeout(this.#historyTimer)
    this.#historyTimer = undefined
    if (this.#store.persistent && !this.#discarded) this.#store.saveHistory(this.snapshot())
  }

  #emit(body: ProviderEventBody): void {
    this.#log.append(body)
    if (!this.#store.persistent || this.#closed || this.#historyTimer !== undefined) return
    this.#historyTimer = setTimeout(() => this.#saveHistory(), HISTORY_SAVE_MS)
    this.#historyTimer.unref()
  }

  #emitRun(
    id: string,
    status: RunStatus,
    extra: { failure?: ProviderFailure; queuePosition?: number } = {},
  ): void {
    const thread = this.#store.state.thread
    const entry = (thread.runHistory ?? []).find((candidate) => candidate.runId === id)
    const queued = thread.queue.find((candidate) => candidate.runId === id)
    const selection = entry?.selection ?? queued?.selection
    const providerId = selection?.provider ?? entry?.providerId
    const instanceId =
      selection === undefined
        ? (entry?.instanceId ?? this.#runs.get(id)?.instanceId)
        : instanceIdOf(selection)
    const run: ProviderRun & { queuePosition?: number } = {
      id,
      status,
      updatedAt: this.#now(),
      ...(providerId === undefined ? {} : { providerId }),
      ...(instanceId === undefined ? {} : { instanceId }),
      ...extra,
    }
    this.#emit({ type: "run.updated", run })
    this.#onChange?.()
  }

  #withRunProviders(snapshot: SessionSnapshot): SessionSnapshot {
    const byId = new Map(
      (this.#store.state.thread.runHistory ?? []).map((entry) => [entry.runId, entry]),
    )
    if (byId.size === 0) return snapshot
    return {
      ...snapshot,
      runs: snapshot.runs.map((run) => {
        const entry = byId.get(run.id)
        if (entry === undefined) return run
        return {
          ...run,
          ...(run.providerId === undefined ? { providerId: entry.providerId } : {}),
          ...(run.instanceId === undefined && entry.instanceId !== undefined
            ? { instanceId: entry.instanceId }
            : {}),
        }
      }),
    }
  }

  #ordinalOf(id: string, fresh = false): number {
    const known = this.#ordinals.get(id)
    if (known !== undefined && !fresh) return known
    this.#nextOrdinal += 1
    this.#ordinals.set(id, this.#nextOrdinal)
    return this.#nextOrdinal
  }

  #upsert(item: TurnItem, fresh = false): void {
    this.#captureItem(item)
    this.#emit({
      type: "item.upserted",
      item: { ...item, ordinal: this.#ordinalOf(item.id, fresh) },
    })
  }

  #base(runId: string, id: string, status: ItemStatus) {
    const at = this.#now()
    const done = status === "completed" || status === "cancelled"
    return {
      id,
      runId,
      ordinal: 0,
      status,
      startedAt: at,
      completedAt: done ? at : null,
      updatedAt: at,
    }
  }

  #userItem(
    runId: string,
    id: string,
    text: string,
    inputIntent: UserInputIntent,
    status: ItemStatus,
    attachments: readonly PromptAttachment[] = [],
    references: readonly PromptReference[] = [],
    modelSwitch?: { previous: ModelSelection; next: ModelSelection },
  ): TurnItem {
    return {
      ...this.#base(runId, id, status),
      type: "user_message",
      text,
      inputIntent,
      ...(attachments.length === 0
        ? {}
        : {
            attachments: attachments.map((attachment) => {
              const { name, mimeType } = attachment
              const id = this.#store.keepImage(attachment)
              return { name, mimeType, ...(id === undefined ? {} : { id }) }
            }),
          }),
      ...(references.length === 0 ? {} : { references }),
      ...(modelSwitch === undefined ? {} : { modelSwitch }),
    }
  }

  #interruptRequest(run: RunRecord): RunInterruptRequestItem {
    return {
      ...this.#base(run.id, `${run.id}:interrupt-request`, "running"),
      type: "run_interrupt_request",
      message: "Interrupt requested",
    }
  }

  #showQueued(turn: QueuedTurn, position: number): void {
    this.#emitRun(turn.runId, "queued", { queuePosition: position })
    this.#upsert(
      this.#userItem(
        turn.runId,
        `${turn.runId}:user`,
        turn.text,
        "queued_turn",
        "pending",
        turn.attachments,
        turn.references,
      ),
    )
  }

  #renumber(): void {
    for (const [index, turn] of this.#store.state.thread.queue.entries()) {
      this.#emitRun(turn.runId, "queued", { queuePosition: index + 1 })
    }
  }

  #queued(runId: string): { ok: true; turn: QueuedTurn } | Refusal {
    const turn = this.#store.state.thread.queue.find((candidate) => candidate.runId === runId)
    if (turn !== undefined) return { ok: true, turn }
    if (this.#runs.has(runId)) return refuse("run_not_queued", `run ${runId} is not queued`)
    return refuse("run_not_found", `run ${runId} does not exist`)
  }

  #dequeue(runId: string, status: "cancelled"): void {
    const thread = this.#store.state.thread
    const turn = thread.queue.find((candidate) => candidate.runId === runId)
    if (turn === undefined) return
    thread.queue = thread.queue.filter((candidate) => candidate !== turn)
    const run = this.#runs.get(runId)
    if (run !== undefined) run.status = status
    this.#emitRun(runId, status)
    this.#upsert(
      this.#userItem(
        runId,
        `${runId}:user`,
        turn.text,
        "queued_turn",
        status,
        turn.attachments,
        turn.references,
      ),
    )
    this.#renumber()
    this.#save()
  }

  #drain(): void {
    const thread = this.#store.state.thread
    if (this.#closed || this.#active !== undefined || thread.queueHeld) return
    const next = thread.queue.shift()
    if (next === undefined) return
    this.#renumber()
    void this.#begin(next, "queued_turn")
  }

  #runEntry(runId: string): HandoffRunRecord {
    const thread = this.#store.state.thread
    thread.runHistory ??= []
    let entry = thread.runHistory.find((candidate) => candidate.runId === runId)
    if (entry === undefined) {
      entry = {
        runId,
        ordinal: 0,
        providerId: thread.provider,
        started: false,
        status: "queued",
        messages: [],
      }
      thread.runHistory.push(entry)
    }
    return entry
  }

  #captureItem(item: TurnItem): void {
    if (item.type === "handoff") return
    const message = historicalMessage(item, {
      providerThreadId:
        this.#store.state.thread.nativeThreads?.[this.#runs.get(item.runId)?.destKey ?? ""]
          ?.resumeId ??
        this.#store.state.thread.resumeId ??
        null,
    })
    if (message === undefined) return
    const entry = this.#runEntry(item.runId)
    const index = entry.messages.findIndex((candidate) => candidate.itemId === message.itemId)
    if (index >= 0) entry.messages[index] = message
    else entry.messages.push(message)
    trimRunHistory(this.#store.state.thread)
  }

  #finalizeRun(run: RunRecord, status: RunStatus): void {
    const thread = this.#store.state.thread
    const entry = this.#runEntry(run.id)
    entry.status = status
    const items = this.#log
      .snapshot()
      .items.filter((item) => item.runId === run.id && item.type !== "handoff")
    const messages = historicalMessages(items, {
      runStatus: status,
      providerThreadId: entry.continuationKey
        ? (thread.nativeThreads?.[entry.continuationKey]?.resumeId ?? thread.resumeId ?? null)
        : (thread.resumeId ?? null),
    })
    if (messages.length > 0) entry.messages = messages
    trimRunHistory(thread)
    if (entry.started && run.ordinal !== undefined && entry.continuationKey !== undefined) {
      thread.nativeThreads ??= {}
      const native = thread.nativeThreads[entry.continuationKey]
      if (native !== undefined) {
        native.lastDeliveredRunOrdinal = Math.max(native.lastDeliveredRunOrdinal ?? 0, run.ordinal)
      }
    }
  }

  #deliveryFor(destKey: string, selection: ModelSelection): HandoffDeliveryRecord {
    const thread = this.#store.state.thread
    thread.deliveries ??= {}
    let record = thread.deliveries[destKey]
    if (record === undefined) {
      record = emptyDelivery(destKey, selection.provider, instanceIdOf(selection))
      thread.deliveries[destKey] = record
    }
    return record
  }

  #handoffItem(run: RunRecord, plan: PreparedHandoff, status: ItemStatus): HandoffItem {
    const fresh = run.handoffItem?.id !== `${run.id}:handoff`
    const item: HandoffItem = {
      ...this.#base(run.id, `${run.id}:handoff`, status),
      type: "handoff",
      contextHandoffId: plan.contextHandoffId,
      fromProviderIds: plan.fromProviderIds,
      toProviderId: plan.toProviderId,
      fromModelSelections: plan.fromSelections,
      toModel: plan.toModel,
      strategy: plan.strategy,
      ...(plan.contextText === "" ? {} : { summary: plan.contextText }),
      ordinal: !fresh && run.handoffItem !== undefined ? run.handoffItem.ordinal : 0,
    }
    run.handoffItem = item
    return item
  }

  #setHandoffStatus(run: RunRecord, status: ItemStatus): void {
    if (run.handoff === undefined || run.handoffItem === undefined) return
    const at = this.#now()
    this.#upsert({
      ...run.handoffItem,
      status,
      completedAt: status === "completed" || status === "failed" ? at : null,
      updatedAt: at,
    })
  }

  #prepareHandoff(
    run: RunRecord,
    selection: ModelSelection,
    text: string,
    destKey: string,
  ): HandoffPreparation {
    const thread = this.#store.state.thread
    const delivery = thread.deliveries?.[destKey]
    const sources: HandoffSourceRun[] = (thread.runHistory ?? [])
      .filter((entry) => entry.runId !== run.id && isHandoffSourceRun(entry))
      .map((entry) => ({
        runId: entry.runId,
        ordinal: entry.ordinal,
        providerId: entry.providerId,
        ...(entry.selection === undefined ? {} : { selection: entry.selection }),
        status: entry.status,
        started: entry.started,
        messages: entry.messages,
      }))
    const destEntry = thread.nativeThreads?.[destKey]
    const skeleton = (
      strategy: HandoffCoverage["strategy"],
      covered: readonly HandoffSourceRun[],
    ): Omit<
      PreparedHandoff,
      "contextText" | "coverageText" | "blocks" | "selectedIds" | "omittedIds"
    > => ({
      itemId: `${run.id}:handoff`,
      contextHandoffId: randomUUID(),
      strategy,
      fromProviderIds: [...new Set(covered.map((entry) => entry.providerId))],
      fromSelections: [
        ...new Map(
          covered
            .flatMap((entry) => (entry.selection === undefined ? [] : [entry.selection]))
            .map((value) => [JSON.stringify(value), value]),
        ).values(),
      ],
      toProviderId: selection.provider,
      toModel: selection,
      destKey,
      coveredTo: covered[covered.length - 1]?.ordinal ?? run.ordinal ?? 0,
      forceNewThread: false,
    })
    if (delivery?.state === "pending" && (delivery.pendingItemIds?.length ?? 0) > 0) {
      if (!delivery.recoveryArmed) {
        armRecovery(delivery)
        const coverage = coveredRuns(
          sources,
          destEntry ? (destEntry.lastDeliveredRunOrdinal ?? 0) : undefined,
        )
        return {
          kind: "fail",
          message: UNCERTAIN_MESSAGE,
          item: skeleton(
            coverage?.strategy ??
              (destEntry ? "delta_since_target_last_seen" : "full_thread_summary"),
            coverage?.runs ?? sources,
          ),
        }
      }
    }
    const recovery = delivery?.state === "pending" && delivery.recoveryArmed === true
    const previousInstanceId = thread.instanceId ?? thread.provider
    const activeKey =
      thread.resumeId === undefined && sources.length === 0
        ? destKey
        : this.#continuationKeyOf(previousInstanceId, thread.provider)
    if (!recovery && destKey === activeKey) return { kind: "none" }
    const coverage = recovery
      ? coveredRuns(sources, undefined)
      : destEntry === undefined
        ? coveredRuns(sources, undefined)
        : coveredRuns(sources, destEntry.lastDeliveredRunOrdinal ?? 0)
    if (coverage === undefined) return { kind: "none" }
    const allMessages = coverage.runs.flatMap((entry) => entry.messages)
    const messages = recovery
      ? allMessages
      : filterUndelivered(allMessages, delivery?.deliveredItemIds ?? [])
    if (messages.length === 0) return { kind: "none" }
    const skeletonBase = skeleton(coverage.strategy, coverage.runs)
    const base = recovery ? { ...skeletonBase, forceNewThread: true } : skeletonBase
    const adapter = run.adapter
    if (destKey !== activeKey) {
      const previousAdapter = this.#adapterForInstance(previousInstanceId, thread.provider)
      if (previousAdapter?.hasBackgroundWork?.(this.#threadId) === true) {
        return { kind: "fail", message: BACKGROUND_SOURCE_MESSAGE, item: base }
      }
    }
    if (adapter?.supportsProviderSwitching !== true) {
      return {
        kind: "fail",
        message:
          "El proveedor de destino no admite el traspaso de contexto (supportsProviderSwitching).",
        item: base,
      }
    }
    try {
      if (adapter?.hasBackgroundWork?.(this.#threadId) === true) {
        return { kind: "fail", message: BACKGROUND_DEST_MESSAGE, item: base }
      }
      const usage = this.#usageByKey.get(destKey)
      const delivered = new Set(delivery?.deliveredItemIds ?? [])
      const deliveredBytes = (thread.runHistory ?? [])
        .flatMap((entry) => entry.messages)
        .filter((message) => delivered.has(message.itemId))
        .reduce((total, message) => total + utf8Bytes(message.text), 0)
      const budget = handoffBudget({
        env: this.#env ?? process.env,
        catalogWindowTokens: this.#contextWindowTokens?.(selection),
        reportedMaxTokens: usage?.maxTokens ?? destEntry?.usedTokens,
        autoCompactThreshold: usage?.autoCompactThreshold,
        nativeUsedTokens: usage?.usedTokens ?? destEntry?.usedTokens,
        deliveredHistoryBytes: deliveredBytes,
        currentText: text,
      })
      const selectionResult = selectHistory({
        messages,
        threadId: this.#threadId,
        fromOrdinal: coverage.fromOrdinal,
        toOrdinal: coverage.toOrdinal,
        budget,
      })
      const rendered = renderContext({
        threadId: this.#threadId,
        coverage,
        messages: selectionResult.selected,
        omittedIds: selectionResult.omittedIds,
      })
      return {
        kind: "ready",
        plan: {
          ...base,
          contextText: rendered.contextText,
          coverageText: rendered.coverageText,
          blocks: selectionResult.selected.map((message, index) => ({
            role: message.role,
            text: rendered.blocks[index] ?? "",
          })),
          selectedIds: selectionResult.selected.map((message) => message.itemId),
          omittedIds: [...selectionResult.omittedIds],
        },
      }
    } catch (error) {
      if (error instanceof HandoffBudgetError) {
        return { kind: "fail", message: error.message, item: base }
      }
      return {
        kind: "fail",
        message: prepareMessage(run.ordinal ?? 0),
        item: base,
      }
    }
  }

  async #begin(turn: QueuedTurn, intent: UserInputIntent): Promise<void> {
    const thread = this.#store.state.thread
    const selection = turn.selection ?? thread.selection
    const runtimeMode = turn.runtimeMode ?? thread.runtimeMode
    const interactionMode = turn.interactionMode ?? thread.interactionMode
    const destKey = this.#continuationKeyOf(instanceIdOf(selection), selection.provider)
    const previous = thread.resumeId === undefined ? undefined : thread.selection
    const previousInstanceId = thread.instanceId ?? thread.provider
    const sameContinuation =
      this.#continuationKeyOf(previousInstanceId, thread.provider) === destKey
    const switched =
      previous !== undefined &&
      sameContinuation &&
      previous.provider === selection.provider &&
      (previous.model !== selection.model || effortOf(previous) !== effortOf(selection))
    const run = this.#record(turn.runId, "starting")
    run.instanceId = instanceIdOf(selection)
    run.adapter = this.#adapterForInstance(run.instanceId, selection.provider)
    if (run.adapter !== undefined) {
      this.#resolver()?.beginTurn(run.instanceId)
      run.turnCounted = true
    }
    thread.nextRunOrdinal = (thread.nextRunOrdinal ?? 0) + 1
    run.ordinal = thread.nextRunOrdinal
    run.destKey = destKey
    const entry = this.#runEntry(run.id)
    entry.ordinal = run.ordinal
    entry.providerId = selection.provider
    entry.instanceId = run.instanceId
    entry.selection = selection
    entry.continuationKey = destKey
    entry.started = true
    this.#usedProviders.add(selection.provider)
    entry.status = "starting"
    this.#runs.set(run.id, run)
    this.#active = run
    this.#lastRunId = run.id
    thread.selection = selection
    thread.runtimeMode = runtimeMode
    thread.interactionMode = interactionMode
    thread.activeRunId = run.id
    this.#touch(turn.text, this.#now())
    const preparation = this.#prepareHandoff(run, selection, turn.text, destKey)
    let handoffPlan: PreparedHandoff | undefined
    if (preparation.kind === "ready") {
      handoffPlan = preparation.plan
      run.handoff = handoffPlan
    }
    this.#emitRun(run.id, "starting")
    if (preparation.kind === "ready") {
      this.#upsert(this.#handoffItem(run, preparation.plan, "running"), true)
    } else if (preparation.kind === "fail") {
      const skeletonPlan: PreparedHandoff = {
        ...preparation.item,
        contextText: "",
        coverageText: "",
        blocks: [],
        selectedIds: [],
        omittedIds: [],
      }
      run.handoff = skeletonPlan
      this.#upsert(this.#handoffItem(run, skeletonPlan, "failed"), true)
    }
    this.#upsert(
      this.#userItem(
        run.id,
        `${run.id}:user`,
        turn.text,
        intent,
        "completed",
        turn.attachments,
        turn.references,
        switched && preparation.kind === "none" ? { previous, next: selection } : undefined,
      ),
      true,
    )
    this.#saveHistory()
    if (!this.#save()) {
      thread.queueHeld = true
      await this.#failPrepared(run, SAVE_FAILED_MESSAGE)
      return
    }
    if (preparation.kind === "fail") {
      run.ready = Promise.resolve(this.#failPrepared(run, preparation.message))
      await run.ready
      return
    }
    run.ready = this.#launch(run, turn, {
      selection,
      runtimeMode,
      interactionMode,
      ...(turn.attachments === undefined ? {} : { attachments: turn.attachments }),
    }).catch((error: unknown) => this.#fail(run, error))
    await run.ready
    run.opening = false
  }

  async #failPrepared(run: RunRecord, message: string): Promise<void> {
    if (!this.#hasBackgroundWork()) await this.#closeThread()
    const failure: ProviderFailure = {
      class: "provider_error",
      message: message.slice(0, 500),
      retryable: true,
    }
    this.#upsert({
      ...this.#base(run.id, `${run.id}:error`, "failed"),
      type: "error",
      failure,
    })
    this.#finish(run, "failed", failure)
  }

  async #launch(
    run: RunRecord,
    turn: QueuedTurn,
    settings: {
      selection: ModelSelection
      runtimeMode: RuntimeMode
      interactionMode: InteractionMode
      attachments?: readonly PromptAttachment[]
    },
  ): Promise<void> {
    run.opening = true
    const adapter = run.adapter
    if (adapter === undefined) throw new Error("no provider adapter")
    const { selection } = settings
    let { text } = turn
    if (turn.references !== undefined) {
      const resolved = await this.#agentText(text, turn.references, selection.provider)
      this.#assertLive(run)
      if (!resolved.ok) throw new Error(resolved.message)
      text = resolved.text
    }
    const instructions = this.#clientInstructions()
    const thread = this.#store.state.thread
    const destKey =
      run.destKey ?? this.#continuationKeyOf(instanceIdOf(selection), selection.provider)
    const plan = run.handoff?.destKey === destKey ? run.handoff : undefined
    const delivery =
      plan === undefined && thread.deliveries?.[destKey]?.deferredContext === undefined
        ? thread.deliveries?.[destKey]
        : this.#deliveryFor(destKey, selection)
    const slash = isSlashCommandMessage(text)
    if (this.#closing !== undefined) {
      await this.#closing
      this.#assertLive(run)
    }
    if (
      this.#open !== undefined &&
      (this.#open.adapter !== adapter || !sameSelection(this.#open.selection, selection))
    ) {
      await this.#closeThread()
      this.#assertLive(run)
    }
    const input = {
      ...settings,
      instructions,
      ...(await this.#recall(run, turn.text, slash)),
    }
    if (this.#open !== undefined) {
      if (plan === undefined && delivery?.deferredContext !== undefined && !slash) {
        const deferredTo = delivery.deferredCoveredTo
        await adapter.sendTurn({
          threadId: this.#threadId,
          text: withInlineContext(delivery.deferredContext, text),
          ...input,
        })
        completeDeferred(delivery)
        const native = thread.nativeThreads?.[destKey]
        if (native !== undefined && deferredTo !== undefined) {
          native.lastDeliveredRunOrdinal = Math.max(native.lastDeliveredRunOrdinal ?? 0, deferredTo)
        }
        this.#save()
      } else {
        await adapter.sendTurn({ threadId: this.#threadId, text, ...input })
      }
      return
    }
    this.#watch(adapter, input.selection)
    const nextInstanceId = instanceIdOf(input.selection)
    const previousInstanceId = thread.instanceId ?? thread.provider
    const sameContinuation =
      this.#continuationKeyOf(previousInstanceId, thread.provider) === destKey
    const nativeEntry = thread.nativeThreads?.[destKey]
    const resumeId =
      plan?.forceNewThread === true
        ? undefined
        : (nativeEntry?.resumeId ?? (sameContinuation ? thread.resumeId : undefined))
    const base = { threadId: this.#threadId, cwd: this.#cwd, ...input }
    const ensureOpen = async (
      promptText: string,
      deferTurn = false,
    ): Promise<{ resumeId: string }> => {
      const handle =
        resumeId === undefined
          ? await adapter.start({ ...base, text: promptText, deferTurn })
          : await adapter.resume({ ...base, resumeId, text: promptText, deferTurn })
      this.#assertLive(run)
      thread.provider = input.selection.provider
      thread.instanceId = nextInstanceId
      thread.resumeId = handle.resumeId
      thread.nativeThreads ??= {}
      const existing = thread.nativeThreads[destKey]
      thread.nativeThreads[destKey] = {
        continuationKey: destKey,
        providerId: input.selection.provider,
        instanceId: nextInstanceId,
        resumeId: handle.resumeId,
        ...(existing?.lastDeliveredRunOrdinal === undefined
          ? {}
          : { lastDeliveredRunOrdinal: existing.lastDeliveredRunOrdinal }),
        ...(existing?.usedTokens === undefined ? {} : { usedTokens: existing.usedTokens }),
      }
      if (delivery !== undefined) delivery.resumeId = handle.resumeId
      this.#save()
      return handle
    }
    if (plan !== undefined && delivery !== undefined) {
      if (plan.forceNewThread) {
        resetDelivery(delivery)
        delete thread.nativeThreads?.[destKey]
      }
      if (adapter.hasBackgroundWork?.(this.#threadId) === true) {
        throw new HandoffRunError(BACKGROUND_DEST_MESSAGE)
      }
      beginDelivery(delivery, plan)
      this.#save()
      const native = adapter.injectHistory !== undefined
      if (slash && !native) {
        deferDelivery(delivery, plan)
        rollbackDelivery(delivery)
        this.#save()
        await ensureOpen(text)
        this.#setHandoffStatus(run, "completed")
        return
      }
      if (native && adapter.injectHistory !== undefined) {
        const injectHistory = adapter.injectHistory
        try {
          await ensureOpen(text, true)
        } catch (error) {
          rollbackDelivery(delivery)
          this.#save()
          throw error
        }
        try {
          await injectHistory(this.#threadId, {
            coverage: plan.coverageText,
            messages: plan.blocks,
          })
        } catch (error) {
          this.#assertLive(run)
          if (isMethodNotFound(error)) {
            if (slash) {
              deferDelivery(delivery, plan)
              rollbackDelivery(delivery)
              this.#save()
              await adapter.sendTurn({ threadId: this.#threadId, text, ...input })
              this.#setHandoffStatus(run, "completed")
              return
            }
            try {
              await adapter.sendTurn({
                threadId: this.#threadId,
                text: withInlineContext(plan.contextText, text),
                ...input,
              })
            } catch (sendError) {
              rollbackDelivery(delivery)
              this.#save()
              throw sendError
            }
            completeDelivery(delivery, "inline")
            const nativeThread = thread.nativeThreads?.[destKey]
            if (nativeThread !== undefined) nativeThread.lastDeliveredRunOrdinal = plan.coveredTo
            this.#save()
            this.#setHandoffStatus(run, "completed")
            return
          }
          markPendingUncertain(delivery)
          this.#save()
          throw new HandoffRunError(UNCERTAIN_MESSAGE)
        }
        this.#assertLive(run)
        completeDelivery(delivery, "injected")
        const nativeThread = thread.nativeThreads?.[destKey]
        if (nativeThread !== undefined) nativeThread.lastDeliveredRunOrdinal = plan.coveredTo
        this.#save()
        await adapter.sendTurn({ threadId: this.#threadId, text, ...input })
        this.#setHandoffStatus(run, "completed")
        return
      }
      try {
        await ensureOpen(withInlineContext(plan.contextText, text))
      } catch (error) {
        rollbackDelivery(delivery)
        this.#save()
        throw error
      }
      completeDelivery(delivery, "inline")
      const nativeThread = thread.nativeThreads?.[destKey]
      if (nativeThread !== undefined) nativeThread.lastDeliveredRunOrdinal = plan.coveredTo
      this.#save()
      this.#setHandoffStatus(run, "completed")
      return
    }
    if (delivery?.deferredContext !== undefined && !slash) {
      const deferredTo = delivery.deferredCoveredTo
      await ensureOpen(withInlineContext(delivery.deferredContext, text))
      completeDeferred(delivery)
      const nativeThread = thread.nativeThreads?.[destKey]
      if (nativeThread !== undefined && deferredTo !== undefined) {
        nativeThread.lastDeliveredRunOrdinal = Math.max(
          nativeThread.lastDeliveredRunOrdinal ?? 0,
          deferredTo,
        )
      }
      this.#save()
      return
    }
    await ensureOpen(text)
  }

  #watch(adapter: ProviderAdapter, selection: ModelSelection): void {
    const open: OpenThread = { adapter, selection }
    this.#open = open
    adapter.onBackgroundWork?.(this.#threadId, () => this.#onChange?.())
    const stream = adapter.events(this.#threadId)
    void (async () => {
      for await (const event of stream) {
        if (this.#open !== open) break
        if (event.type === "limits.updated") {
          this.#onLimits?.(instanceIdOf(selection), event.limits)
        }
        this.#onAdapterEvent(event)
      }
    })().catch(() => undefined)
  }

  async #closeThread(): Promise<boolean> {
    const open = this.#open
    this.#open = undefined
    if (open === undefined) return true
    const ended = this.#memory?.end()
    const closing = open.adapter
      .close(this.#threadId)
      .then(
        () => true,
        () => false,
      )
      .then(async (stopped) => {
        await ended
        return stopped
      })
      .finally(() => {
        if (this.#closing === closing) this.#closing = undefined
      })
    this.#closing = closing
    if (!this.#closed) this.#expireRequests()
    const stopped = await closing
    if (!stopped && !this.#closed) this.#noticeUnconfirmedStop()
    return stopped
  }

  #expireRequests(): void {
    this.#broker.expire({ threadId: this.#threadId })
    if (this.#pending.size === 0) return
    for (const [requestId, item] of this.#pending) {
      const at = this.#now()
      this.#upsert({
        ...item,
        status: "cancelled",
        completedAt: at,
        updatedAt: at,
        ...(item.type === "approval_request" ? { live: false } : {}),
      })
      this.#emit({ type: "request.resolved", requestId, resolution: "expired" })
    }
    this.#pending.clear()
    this.#save()
  }

  #noticeUnconfirmedStop(): void {
    const runId = this.#lastRunId
    if (runId === undefined) return
    this.#upsert({
      ...this.#base(runId, `${runId}:stop-unconfirmed`, "completed"),
      type: "system_notice",
      message: STOP_UNCONFIRMED_MESSAGE,
      level: "warning",
    })
  }

  #assertLive(run: RunRecord): void {
    if (isTerminalRunStatus(run.status)) throw new Error("the run ended while it was starting")
  }

  async #fail(run: RunRecord, error: unknown): Promise<void> {
    if (isTerminalRunStatus(run.status)) return
    await this.#closeThread()
    if (isTerminalRunStatus(run.status)) return
    this.#setHandoffStatus(run, "failed")
    const failure = failureOf(error)
    this.#upsert({
      ...this.#base(run.id, `${run.id}:error`, "failed"),
      type: "error",
      failure,
    })
    this.#finish(run, "failed", failure)
  }

  #mapRun(adapterRunId: string): string {
    const known = this.#adapterRuns.get(adapterRunId)
    if (known !== undefined) return known
    const target = this.#active?.id ?? this.#lastRunId ?? adapterRunId
    this.#adapterRuns.set(adapterRunId, target)
    return target
  }

  #itemId(id: string, runId: string): string {
    const known = this.#log.item(id)
    return known === undefined || known.runId === runId ? id : `${runId}:${id}`
  }

  #onAdapterEvent(event: ProviderEvent): void {
    switch (event.type) {
      case "run.updated": {
        const run = this.#runs.get(this.#mapRun(event.run.id))
        if (run === undefined || isTerminalRunStatus(run.status)) return
        const status = event.run.status
        if (isTerminalRunStatus(status)) {
          if (event.run.failure?.code === SESSION_NOT_FOUND) this.#recoverSession(run)
          if (run.interrupt !== undefined) this.#confirmInterrupt(run)
          else this.#finish(run, status, event.run.failure)
        } else if (status === "running" && run.status === "starting") {
          this.#setStatus(run, "running")
        }
        return
      }
      case "item.upserted": {
        const item = event.item
        if (item.type === "user_message") return
        if (item.type === "compaction") this.#memory?.refresh()
        const runId = this.#mapRun(item.runId)
        if (item.type === "error" && this.#runs.get(runId)?.status === "interrupted") return
        this.#upsert({ ...item, id: this.#itemId(item.id, runId), runId })
        if (item.type === "approval_request" || item.type === "user_input_request") {
          if (item.status === "waiting") this.#pending.set(item.requestId, item)
          this.#save()
          this.#syncWaiting()
        }
        return
      }
      case "request.resolved":
        this.#pending.delete(event.requestId)
        this.#emit({
          type: "request.resolved",
          requestId: event.requestId,
          resolution: event.resolution,
        })
        this.#save()
        this.#syncWaiting()
        return
      case "usage.updated": {
        const run = this.#active ?? this.#runs.get(this.#lastRunId ?? "")
        const key =
          run?.destKey ??
          this.#continuationKeyOf(
            this.#store.state.thread.instanceId ?? this.#store.state.thread.provider,
            this.#store.state.thread.provider,
          )
        this.#usageByKey.set(key, event.usage)
        const native = this.#store.state.thread.nativeThreads?.[key]
        if (native !== undefined) native.usedTokens = event.usage.usedTokens
        this.#emit({ type: "usage.updated", usage: event.usage })
        return
      }
      case "item.delta": {
        const itemId = this.#itemId(event.itemId, this.#active?.id ?? this.#lastRunId ?? "")
        this.#emit({ type: "item.delta", itemId, delta: event.delta })
        return
      }
      default: {
        const { seq, ...body } = event
        void seq
        this.#emit(body as ProviderEventBody)
      }
    }
  }

  #recoverSession(run: RunRecord): void {
    const { selection } = this.#runEntry(run.id)
    if (run.destKey === undefined || selection === undefined) return
    const delivery = this.#deliveryFor(run.destKey, selection)
    delivery.state = "pending"
    armRecovery(delivery)
    void this.#closeThread()
  }

  #syncWaiting(): void {
    const run = this.#active
    if (run === undefined) return
    if (run.status === "running" && this.#pending.size > 0) this.#setStatus(run, "waiting")
    else if (run.status === "waiting" && this.#pending.size === 0) this.#setStatus(run, "running")
  }

  #setStatus(run: RunRecord, status: RunStatus): void {
    run.status = status
    this.#emitRun(run.id, status)
  }

  #finish(run: RunRecord, status: RunStatus, failure?: ProviderFailure): void {
    if (isTerminalRunStatus(run.status)) return
    if (this.#active === run) this.#cancelTools?.(this.#threadId)
    if (run.instanceId !== undefined && run.turnCounted === true) {
      run.turnCounted = false
      this.#resolver()?.endTurn(run.instanceId)
    }
    this.#clearInterrupt(run)
    run.status = status
    this.#lastStatus = status
    this.#store.state.thread.updatedAt = this.#now()
    this.#finalizeRun(run, status)
    this.#emitRun(run.id, status, failure === undefined ? {} : { failure })
    if (this.#active === run) {
      this.#active = undefined
      this.#store.state.thread.activeRunId = undefined
    }
    this.#save()
    this.#saveHistory()
    this.#drain()
  }

  #clearInterrupt(run: RunRecord): void {
    if (run.interrupt !== undefined) this.#timers.clear(run.interrupt.timer)
  }

  #markUnresponsive(run: RunRecord): void {
    const interrupt = run.interrupt
    if (interrupt === undefined || isTerminalRunStatus(run.status)) return
    interrupt.item = { ...interrupt.item, unresponsiveAt: this.#now(), updatedAt: this.#now() }
    this.#upsert(interrupt.item)
  }

  #settleInterrupt(run: RunRecord): void {
    const interrupt = run.interrupt
    if (interrupt === undefined) return
    const at = this.#now()
    this.#upsert({ ...interrupt.item, status: "completed", completedAt: at, updatedAt: at })
  }

  #confirmInterrupt(run: RunRecord): void {
    if (run.interrupt === undefined || isTerminalRunStatus(run.status)) return
    this.#settleInterrupt(run)
    this.#upsert({
      ...this.#base(run.id, `${run.id}:interrupt-result`, "completed"),
      type: "run_interrupt_result",
    })
    this.#broker.cancelThread(this.#threadId)
    this.#store.state.thread.queueHeld = true
    this.#finish(run, "interrupted")
  }

  async #force(run: RunRecord): Promise<void> {
    this.#store.state.thread.queueHeld = true
    this.#cancelTools?.(this.#threadId)
    await this.#closeThread()
    this.#settleInterrupt(run)
    this.#finish(run, "interrupted")
  }

  async #steer(
    run: RunRecord,
    text: string,
    intent: UserInputIntent,
    attachments?: readonly PromptAttachment[],
    references?: readonly PromptReference[],
  ): Promise<Result<PromptAccepted>> {
    const adapter = run.adapter
    if (adapter?.steer === undefined) {
      return refuse("steer_unsupported", "the provider cannot steer a running turn")
    }
    const refusal = attachmentRefusal(adapter.provider, attachments ?? [])
    if (refusal !== undefined) return refuse("validation_error", refusal)
    let agentText = text
    if (references !== undefined && references.length > 0) {
      const resolved = await this.#agentText(text, references, adapter.provider, { steer: true })
      if (!resolved.ok) return refuse("validation_error", resolved.message)
      agentText = resolved.text
    }
    await run.ready
    if (isTerminalRunStatus(run.status))
      return refuse("no_session_running", "the run already ended")
    run.steers += 1
    const id = `${run.id}:steer:${run.steers}`
    this.#upsert(this.#userItem(run.id, id, text, intent, "completed", attachments, references))
    this.#memory?.record(this.#store.state.thread.clientId, text)
    try {
      await adapter.steer(this.#threadId, agentText, attachments)
    } catch (error) {
      this.#upsert(this.#userItem(run.id, id, text, intent, "failed", attachments, references))
      return refuse("steer_unsupported", failureOf(error).message)
    }
    return { ok: true, runId: run.id, status: run.status, stopReason: "steered" }
  }
}
