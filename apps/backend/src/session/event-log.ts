import {
  applyItemDelta,
  type ProviderEvent,
  type ProviderRun,
  type TurnItem,
} from "@aivora/contracts"
import type { ProviderEventBody } from "../providers/adapter.ts"

export const EVENT_WINDOW = 5000

export interface SessionSnapshot {
  readonly seq: number
  readonly runs: readonly ProviderRun[]
  readonly items: readonly TurnItem[]
}

export interface EventSink {
  snapshot(snapshot: SessionSnapshot): void
  event(event: ProviderEvent): void
}

export class EventLog {
  readonly #window: number
  readonly #listeners = new Set<EventSink>()
  readonly #events: ProviderEvent[] = []
  readonly #items = new Map<string, TurnItem>()
  readonly #runs = new Map<string, ProviderRun>()
  #seq: number

  constructor(
    options: {
      readonly window?: number
      readonly seq?: number
      readonly runs?: readonly ProviderRun[]
      readonly items?: readonly TurnItem[]
    } = {},
  ) {
    this.#window = options.window ?? EVENT_WINDOW
    this.#seq = options.seq ?? 0
    for (const run of options.runs ?? []) this.#runs.set(run.id, run)
    for (const item of options.items ?? []) this.#items.set(item.id, item)
  }

  get seq(): number {
    return this.#seq
  }

  item(id: string): TurnItem | undefined {
    return this.#items.get(id)
  }

  append(body: ProviderEventBody): ProviderEvent {
    this.#seq += 1
    const event = { ...body, seq: this.#seq } as ProviderEvent
    this.#events.push(event)
    if (this.#events.length > this.#window) this.#events.shift()
    this.#apply(event)
    for (const listener of this.#listeners) listener.event(event)
    return event
  }

  snapshot(): SessionSnapshot {
    return {
      seq: this.#seq,
      runs: [...this.#runs.values()],
      items: [...this.#items.values()].sort((a, b) => a.ordinal - b.ordinal),
    }
  }

  follow(cursor: number | undefined, sink: EventSink): () => void {
    const from = cursor ?? 0
    const first = this.#events[0]
    if (from < this.#seq) {
      if (first !== undefined && first.seq <= from + 1) {
        for (const event of this.#events) if (event.seq > from) sink.event(event)
      } else {
        sink.snapshot(this.snapshot())
      }
    } else if (from > this.#seq) {
      sink.snapshot(this.snapshot())
    }
    this.#listeners.add(sink)
    return () => {
      this.#listeners.delete(sink)
    }
  }

  #apply(event: ProviderEvent): void {
    if (event.type === "run.updated") this.#runs.set(event.run.id, event.run)
    else if (event.type === "item.upserted") this.#items.set(event.item.id, event.item)
    else if (event.type === "item.delta") {
      const target = this.#items.get(event.itemId)
      const [next] = target === undefined ? [] : applyItemDelta([target], event)
      if (next !== undefined) this.#items.set(next.id, next)
    }
  }
}
