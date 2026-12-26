import type {
  InteractionMode,
  ModelSelection,
  PromptAttachment,
  ProviderEvent,
  ProviderId,
  RuntimeMode,
} from "@aivora/contracts"

type WithoutSeq<T> = T extends unknown ? Omit<T, "seq"> : never

export type ProviderEventBody = WithoutSeq<ProviderEvent>

export type ProviderEventStream = AsyncIterable<ProviderEvent>

export interface ThreadStart {
  readonly threadId: string
  readonly cwd: string
  readonly selection: ModelSelection
  readonly text: string
  readonly attachments?: readonly PromptAttachment[]
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
  readonly instructions?: string
  readonly memory?: string
  readonly deferTurn?: boolean
}

export interface ThreadResume extends Omit<ThreadStart, "text"> {
  readonly resumeId: string
  readonly text?: string
}

export interface HistoryInjection {
  readonly coverage: string
  readonly messages: readonly { readonly role: "user" | "assistant"; readonly text: string }[]
}

export interface TurnInput {
  readonly threadId: string
  readonly selection: ModelSelection
  readonly text: string
  readonly attachments?: readonly PromptAttachment[]
  readonly runtimeMode?: RuntimeMode
  readonly interactionMode?: InteractionMode
  readonly instructions?: string
  readonly memory?: string
}

export interface ThreadHandle {
  readonly resumeId: string
}

export interface ProviderAdapter {
  readonly provider: ProviderId
  readonly supportsProviderSwitching?: boolean
  start(input: ThreadStart): Promise<ThreadHandle>
  resume(input: ThreadResume): Promise<ThreadHandle>
  sendTurn(input: TurnInput): Promise<void>
  injectHistory?(threadId: string, input: HistoryInjection): Promise<void>
  hasBackgroundWork?(threadId: string): boolean
  onBackgroundWork?(threadId: string, listener: () => void): void
  steer?(threadId: string, text: string, attachments?: readonly PromptAttachment[]): Promise<void>
  interrupt(threadId: string): Promise<void>
  respond(threadId: string, requestId: string, response: unknown): Promise<void>
  close(threadId: string): Promise<void>
  events(threadId: string): ProviderEventStream
}

class Subscription implements ProviderEventStream {
  readonly #buffer: ProviderEvent[] = []
  readonly #waiters: ((result: IteratorResult<ProviderEvent>) => void)[] = []
  #ended = false

  push(event: ProviderEvent): void {
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: event, done: false })
    else this.#buffer.push(event)
  }

  end(): void {
    this.#ended = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<ProviderEvent> {
    return {
      next: () => {
        const event = this.#buffer.shift()
        if (event !== undefined) return Promise.resolve({ value: event, done: false })
        if (this.#ended) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
      return: () => Promise.resolve({ value: undefined, done: true }),
    }
  }
}

export class ProviderEventHub {
  readonly #seq = new Map<string, number>()
  readonly #subscriptions = new Map<string, Set<Subscription>>()

  subscribe(threadId: string): ProviderEventStream {
    const subscription = new Subscription()
    const set = this.#subscriptions.get(threadId) ?? new Set()
    set.add(subscription)
    this.#subscriptions.set(threadId, set)
    return subscription
  }

  emit(threadId: string, body: ProviderEventBody): void {
    const seq = (this.#seq.get(threadId) ?? 0) + 1
    this.#seq.set(threadId, seq)
    const event = { ...body, seq } as ProviderEvent
    for (const subscription of this.#subscriptions.get(threadId) ?? []) subscription.push(event)
  }

  end(threadId: string): void {
    for (const subscription of this.#subscriptions.get(threadId) ?? []) subscription.end()
    this.#subscriptions.delete(threadId)
  }
}
