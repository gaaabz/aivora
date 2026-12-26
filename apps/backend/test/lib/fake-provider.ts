import type {
  ApprovalRequestItem,
  ModelSelection,
  PromptAttachment,
  ProviderId,
  ProviderRun,
} from "@aivora/contracts"
import {
  type HistoryInjection,
  type ProviderAdapter,
  ProviderEventHub,
  type ThreadHandle,
  type ThreadResume,
  type ThreadStart,
  type TurnInput,
} from "../../src/providers/adapter.ts"
import type { RequestBroker, RequestOutcome } from "../../src/providers/request-broker.ts"

export const THREAD = "main"

export const SELECTION: ModelSelection = {
  provider: "claude",
  model: "claude-opus-5-5",
  options: [],
}

export class FakeAdapter implements ProviderAdapter {
  readonly provider: ProviderId
  readonly supportsProviderSwitching: boolean | undefined
  readonly hub = new ProviderEventHub()
  readonly calls: string[] = []
  readonly attachments: (readonly PromptAttachment[])[] = []
  readonly instructions: (string | undefined)[] = []
  readonly memories: (string | undefined)[] = []
  mute = false
  rich = false
  failStart = false
  startGate: Promise<void> | undefined
  closeGate: Promise<void> | undefined
  backgroundWork = false
  backgroundChanged: () => void = () => undefined
  injectMode: "ok" | "methodNotFound" | "error" = "ok"
  injections: HistoryInjection[] = []
  releaseInterrupt: () => void = () => undefined
  steer?: ProviderAdapter["steer"]
  injectHistory?: (threadId: string, input: HistoryInjection) => Promise<void>
  #runs = 0
  static #sequence = 0
  #currentRunId = ""
  #broker: RequestBroker
  readonly #thread: string

  constructor(
    broker: RequestBroker,
    options: {
      steer?: boolean
      provider?: ProviderId
      supportsSwitching?: boolean
      inject?: "ok" | "methodNotFound" | "error" | "none"
      background?: boolean
      rich?: boolean
      thread?: string
    } = {},
  ) {
    this.#broker = broker
    this.#thread = options.thread ?? THREAD
    this.provider = options.provider ?? "claude"
    this.supportsProviderSwitching =
      options.supportsSwitching ?? (this.provider === "acp" ? undefined : true)
    this.rich = options.rich ?? false
    this.backgroundWork = options.background ?? false
    if (options.steer) {
      this.steer = async (_threadId, text, attachments) => {
        this.#receive(attachments)
        this.calls.push(`steer:${text}`)
      }
    }
    if (options.inject !== undefined && options.inject !== "none") {
      this.injectMode = options.inject
      this.injectHistory = async (_threadId, input) => {
        this.injections.push(input)
        this.calls.push(`inject:${input.coverage}::${input.messages.length}`)
        if (this.injectMode === "methodNotFound") {
          throw Object.assign(new Error("method not found"), { code: -32601 })
        }
        if (this.injectMode === "error") throw new Error("injection failed")
      }
    }
  }

  hasBackgroundWork(): boolean {
    return this.backgroundWork
  }

  get adapterRunId(): string {
    return this.#currentRunId
  }

  async start(input: ThreadStart): Promise<ThreadHandle> {
    this.calls.push(`start:${input.text}`)
    this.instructions.push(input.instructions)
    this.memories.push(input.memory)
    this.#receive(input.attachments)
    if (this.failStart) throw new Error("boom start")
    await this.#held()
    if (!input.deferTurn) this.#begin()
    return { resumeId: this.provider === "claude" ? "native-1" : `native-${this.provider}-1` }
  }

  async resume(input: ThreadResume): Promise<ThreadHandle> {
    this.calls.push(`resume:${input.resumeId}:${input.text}`)
    this.instructions.push(input.instructions)
    this.memories.push(input.memory)
    this.#receive(input.attachments)
    if (!input.deferTurn) this.#begin()
    return { resumeId: input.resumeId }
  }

  async sendTurn(input: TurnInput): Promise<void> {
    this.calls.push(`turn:${input.text}:${input.selection.model}`)
    this.instructions.push(input.instructions)
    this.memories.push(input.memory)
    this.#receive(input.attachments)
    await this.#held()
    this.#begin()
  }

  interrupt(): Promise<void> {
    this.calls.push("interrupt")
    if (!this.mute) return Promise.resolve()
    return new Promise((resolve) => {
      this.releaseInterrupt = resolve
    })
  }

  async respond(threadId: string, requestId: string, response: unknown): Promise<void> {
    this.#broker.respond(requestId, response, { threadId })
  }

  async close(threadId: string): Promise<void> {
    this.calls.push("close")
    await this.closeGate
    this.backgroundWork = false
    this.#broker.expire({ threadId })
    this.hub.end(threadId)
  }

  events(threadId: string) {
    return this.hub.subscribe(threadId)
  }

  finish(status: ProviderRun["status"] = "completed"): void {
    this.hub.emit(this.#thread, {
      type: "run.updated",
      run: { id: this.adapterRunId, status, updatedAt: new Date().toISOString() },
    })
  }

  openApproval(requestId: string): void {
    const at = new Date().toISOString()
    const item: ApprovalRequestItem = {
      id: requestId,
      runId: this.adapterRunId,
      ordinal: 2,
      status: "waiting",
      startedAt: at,
      completedAt: null,
      updatedAt: at,
      type: "approval_request",
      requestId,
      requestKind: "command",
      prompt: "Run it?",
      reason: null,
      options: [{ decision: "accept", label: "Approve" }],
      live: true,
    }
    this.#broker.open({
      threadId: this.#thread,
      provider: this.provider,
      item,
      emit: (body) => this.hub.emit(this.#thread, body),
      validate: (response) =>
        typeof response === "object" && response !== null && "decision" in response,
    })
  }

  openQuestion(requestId: string): Promise<RequestOutcome> {
    const at = new Date().toISOString()
    return this.#broker.open({
      threadId: this.#thread,
      provider: this.provider,
      item: {
        id: requestId,
        runId: this.adapterRunId,
        ordinal: 2,
        status: "waiting",
        startedAt: at,
        completedAt: null,
        updatedAt: at,
        type: "user_input_request",
        requestId,
        questions: [{ id: "q", header: "Formato", question: "¿Cuál?", options: [] }],
      },
      emit: (body) => this.hub.emit(this.#thread, body),
      validate: (response) =>
        typeof response === "object" && response !== null && "answers" in response,
    }).outcome
  }

  async #held(): Promise<void> {
    if (this.startGate === undefined) return
    const gate = this.startGate
    this.startGate = undefined
    await gate
    throw new Error("closed while it was starting")
  }

  #receive(attachments: readonly PromptAttachment[] | undefined): void {
    if (attachments !== undefined) this.attachments.push(attachments)
  }

  #begin(): void {
    this.#runs += 1
    FakeAdapter.#sequence += 1
    this.#currentRunId = `adapter-run-${this.provider}-${FakeAdapter.#sequence}`
    const at = new Date().toISOString()
    this.hub.emit(this.#thread, {
      type: "run.updated",
      run: { id: this.adapterRunId, status: "running", updatedAt: at },
    })
    this.hub.emit(this.#thread, {
      type: "item.upserted",
      item: {
        id: `adapter-user-${this.#runs}`,
        runId: this.adapterRunId,
        ordinal: 1,
        status: "completed",
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        type: "user_message",
        text: "adapter echo",
        inputIntent: "turn_start",
      },
    })
    this.hub.emit(this.#thread, {
      type: "item.upserted",
      item: {
        id: `answer-${this.#runs}`,
        runId: this.adapterRunId,
        ordinal: 1,
        status: "running",
        startedAt: at,
        completedAt: null,
        updatedAt: at,
        type: "assistant_message",
        text: "he",
        streaming: true,
      },
    })
    this.hub.emit(this.#thread, {
      type: "item.delta",
      itemId: `answer-${this.#runs}`,
      delta: "llo",
    })
    if (this.rich) {
      const richBase = {
        runId: this.adapterRunId,
        ordinal: 5,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
      }
      this.hub.emit(this.#thread, {
        type: "item.upserted",
        item: {
          ...richBase,
          id: `reasoning-${this.#runs}`,
          status: "completed" as const,
          type: "reasoning" as const,
          text: "SECRET REASONING",
          streaming: false,
        },
      })
      this.hub.emit(this.#thread, {
        type: "item.upserted",
        item: {
          ...richBase,
          id: `tool-${this.#runs}`,
          status: "completed" as const,
          type: "dynamic_tool" as const,
          name: "mcp.secret",
          input: {},
        },
      })
      this.hub.emit(this.#thread, {
        type: "item.upserted",
        item: {
          ...richBase,
          id: `command-${this.#runs}`,
          status: "completed" as const,
          type: "command_execution" as const,
          command: "ls",
          output: "listing",
          exitCode: 0,
        },
      })
      this.hub.emit(this.#thread, {
        type: "item.upserted",
        item: {
          ...richBase,
          id: `filechange-${this.#runs}`,
          status: "completed" as const,
          type: "file_change" as const,
          path: "src/b.ts",
          additions: 1,
          deletions: 0,
        },
      })
    }
  }
}
