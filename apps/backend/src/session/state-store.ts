import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import {
  type InteractionMode,
  MAIN_THREAD_ID,
  type ModelSelection,
  type PromptAttachment,
  type PromptReference,
  type ProviderId,
  type ProviderRun,
  parseProviderEvent,
  type RunStatus,
  type RuntimeMode,
  type TurnItem,
} from "@aivora/contracts"
import {
  type HistoryEntries,
  readHistory,
  readRecord,
  removeThread,
  THREADS_DIR,
  writeHistory,
  writeRecord,
} from "../database.ts"
import type { IdleCompaction } from "../providers/claude/claude-resume-dialog.ts"
import { isRecord, writeStored } from "../stored-file.ts"
import type { HandoffDeliveryRecord } from "./handoff-delivery.ts"
import type { HistoricalMessage } from "./handoff-history.ts"

export const STATE_FILE = "session-state.json"
export const HISTORY_FILE = "session-history.json"
export const ATTACHMENTS_DIR = "session-attachments"
export const RUN_HISTORY_LIMIT_BYTES = 2 * 1024 * 1024

export interface NativeThreadRecord {
  continuationKey: string
  providerId: ProviderId
  instanceId?: string
  resumeId: string
  lastDeliveredRunOrdinal?: number
  usedTokens?: number
}

export interface HandoffRunRecord {
  runId: string
  ordinal: number
  providerId: ProviderId
  instanceId?: string
  selection?: ModelSelection
  continuationKey?: string
  started: boolean
  status: RunStatus
  messages: HistoricalMessage[]
}

export function trimRunHistory(thread: ThreadState): void {
  const runs = thread.runHistory ?? []
  while (runs.length > 1 && JSON.stringify(runs).length > RUN_HISTORY_LIMIT_BYTES) {
    runs.shift()
  }
  thread.runHistory = runs
}

export interface QueuedTurn {
  readonly runId: string
  text: string
  readonly selection?: ModelSelection
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
  readonly attachments?: readonly PromptAttachment[]
  references?: readonly PromptReference[]
}

export interface ThreadState {
  provider: ProviderId
  instanceId?: string
  resumeId?: string
  selection: ModelSelection
  runtimeMode: RuntimeMode
  interactionMode: InteractionMode
  cursor: number
  activeRunId?: string
  queue: QueuedTurn[]
  queueHeld: boolean
  pendingRequests: string[]
  nativeThreads?: Record<string, NativeThreadRecord>
  deliveries?: Record<string, HandoffDeliveryRecord>
  runHistory?: HandoffRunRecord[]
  nextRunOrdinal?: number
  title?: string
  updatedAt?: string
  clientId?: string
  archivedAt?: string
}

export interface Preferences {
  idleCompaction: IdleCompaction
}

export interface StoredState {
  thread: ThreadState
  preferences: Preferences
}

export interface SessionHistory {
  readonly runs: readonly ProviderRun[]
  readonly items: readonly TurnItem[]
}

export interface StateStoreOptions {
  readonly selection: ModelSelection
  readonly dir?: string
  readonly threadId?: string
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function historyOf(stored: HistoryEntries): SessionHistory {
  const events = [
    ...listOf(stored.runs).map((run) => ({ type: "run.updated", seq: 1, run })),
    ...listOf(stored.items).map((item) => ({ type: "item.upserted", seq: 1, item })),
  ].flatMap((candidate) => {
    try {
      const parsed = parseProviderEvent(candidate)
      return parsed.kind === "event" ? [parsed.event] : []
    } catch {
      return []
    }
  })
  return {
    runs: events.flatMap((event) => (event.type === "run.updated" ? [event.run] : [])),
    items: events
      .flatMap((event) => (event.type === "item.upserted" ? [event.item] : []))
      .sort((a, b) => a.ordinal - b.ordinal),
  }
}

function historyFromMessages(runs: readonly HandoffRunRecord[]): SessionHistory {
  const at = new Date(0).toISOString()
  let ordinal = 0
  return historyOf({
    runs: runs.map((run) => ({
      id: run.runId,
      status: run.status,
      updatedAt: at,
      providerId: run.providerId,
      ...(run.instanceId === undefined ? {} : { instanceId: run.instanceId }),
    })),
    items: runs.flatMap((run) =>
      (Array.isArray(run.messages) ? run.messages : []).map((message) => {
        ordinal += 1
        return {
          id: message.itemId,
          runId: run.runId,
          ordinal,
          status: message.status,
          startedAt: null,
          completedAt: null,
          updatedAt: at,
          text: message.text,
          ...(message.role === "user"
            ? { type: "user_message", inputIntent: "turn_start" }
            : { type: "assistant_message", streaming: false }),
        }
      }),
    ),
  })
}

function emptyThread(selection: ModelSelection): ThreadState {
  return {
    provider: selection.provider,
    instanceId: selection.instanceId ?? selection.provider,
    selection,
    runtimeMode: "full-access",
    interactionMode: "default",
    cursor: 0,
    queue: [],
    queueHeld: false,
    pendingRequests: [],
    nativeThreads: {},
    deliveries: {},
    runHistory: [],
    nextRunOrdinal: 0,
  }
}

export class StateStore {
  readonly state: StoredState
  history: SessionHistory
  readonly #selection: ModelSelection
  readonly #dir: string | undefined
  readonly #threadId: string
  readonly #folder: string
  readonly #saved = new WeakSet<ProviderRun | TurnItem>()

  constructor({ selection, dir, threadId = MAIN_THREAD_ID }: StateStoreOptions) {
    this.#selection = selection
    this.#dir = dir
    this.#threadId = threadId
    this.#folder = threadId === MAIN_THREAD_ID ? "" : `${THREADS_DIR}/${threadId}/`
    this.state = {
      thread: emptyThread(selection),
      preferences: { idleCompaction: "ask" },
    }
    this.#load()
    const stored = dir === undefined ? undefined : readHistory(dir, threadId)
    this.history =
      stored === undefined
        ? historyFromMessages(this.state.thread.runHistory ?? [])
        : historyOf(stored)
    if (stored !== undefined) this.#remember(this.history)
  }

  get persistent(): boolean {
    return this.#dir !== undefined
  }

  save(): boolean {
    return (
      this.#dir === undefined ||
      writeRecord(this.#dir, `${this.#folder}${STATE_FILE}`, JSON.stringify(this.state))
    )
  }

  saveHistory({ runs, items }: SessionHistory): boolean {
    if (this.#dir === undefined) return true
    const changed = {
      runs: runs.filter((run) => !this.#saved.has(run)),
      items: items.filter((item) => !this.#saved.has(item)),
    }
    if (!writeHistory(this.#dir, this.#threadId, changed)) return false
    this.#remember(changed)
    return true
  }

  keepImage({ mimeType, data }: PromptAttachment): string | undefined {
    if (this.#dir === undefined || !mimeType.startsWith("image/")) return undefined
    const bytes = Buffer.from(data, "base64")
    const id = createHash("sha256").update(bytes).digest("hex")
    const file = join(this.#dir, this.#folder, ATTACHMENTS_DIR, id)
    return existsSync(file) || writeStored(file, bytes) ? id : undefined
  }

  readImage(id: string): Buffer | undefined {
    if (this.#dir === undefined || !/^[0-9a-f]{64}$/.test(id)) return undefined
    try {
      return readFileSync(join(this.#dir, this.#folder, ATTACHMENTS_DIR, id))
    } catch {
      return undefined
    }
  }

  erase(): boolean {
    if (this.#dir !== undefined) {
      try {
        for (const name of [ATTACHMENTS_DIR, HISTORY_FILE, STATE_FILE]) {
          rmSync(join(this.#dir, this.#folder, name), {
            recursive: true,
            force: true,
            maxRetries: 4,
            retryDelay: 25,
          })
        }
        removeThread(this.#dir, this.#threadId)
      } catch {
        return false
      }
    }
    this.history = { runs: [], items: [] }
    const previous = this.state.thread
    this.state.thread = emptyThread(this.#selection)
    if (this.#threadId !== MAIN_THREAD_ID || this.save()) return true
    this.state.thread = previous
    return false
  }

  #remember({ runs, items }: SessionHistory): void {
    for (const entry of [...runs, ...items]) this.#saved.add(entry)
  }

  #load(): void {
    if (this.#dir === undefined) return
    const parsed = readRecord(this.#dir, `${this.#folder}${STATE_FILE}`)
    if (parsed === undefined) return
    const { thread, preferences } = parsed
    if (isRecord(thread)) {
      Object.assign(this.state.thread, thread)
      if (!Array.isArray(thread.queue)) this.state.thread.queue = []
      if (!Array.isArray(thread.pendingRequests)) this.state.thread.pendingRequests = []
      if (!isRecord(this.state.thread.nativeThreads)) this.state.thread.nativeThreads = {}
      if (!isRecord(this.state.thread.deliveries)) this.state.thread.deliveries = {}
      if (!Array.isArray(this.state.thread.runHistory)) this.state.thread.runHistory = []
      if (typeof this.state.thread.nextRunOrdinal !== "number") this.state.thread.nextRunOrdinal = 0
      for (const entry of Object.values(this.state.thread.deliveries)) {
        if (!isRecord(entry)) continue
        if (!Array.isArray(entry.deliveredItemIds)) entry.deliveredItemIds = []
        if (!Array.isArray(entry.omittedItemIds)) entry.omittedItemIds = []
      }
    }
    if (isRecord(preferences) && preferences.idleCompaction === "off") {
      this.state.preferences.idleCompaction = "off"
    }
  }
}
