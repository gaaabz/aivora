import type {
  ApprovalRequestItem,
  ProviderId,
  RequestResolution,
  UserInputRequestItem,
} from "@aivora/contracts"
import type { ProviderEventBody } from "./adapter.ts"

export type RequestItem = ApprovalRequestItem | UserInputRequestItem

export type RequestState = "pending" | RequestResolution

export type RequestErrorCode = "already_resolved" | "request_not_live" | "invalid_response"

export class RequestError extends Error {
  readonly code: RequestErrorCode

  constructor(code: RequestErrorCode, requestId: string) {
    super(`${code}: ${requestId}`)
    this.name = "RequestError"
    this.code = code
  }
}

export type RequestOutcome =
  | { readonly kind: "resolved"; readonly response: unknown }
  | { readonly kind: "cancelled" }
  | { readonly kind: "expired" }

export interface RequestOpen {
  readonly threadId: string
  readonly provider: ProviderId
  readonly item: RequestItem
  readonly emit: (body: ProviderEventBody) => void
  readonly signal?: AbortSignal
  readonly validate?: (response: unknown) => boolean
  readonly complete?: (item: RequestItem, response: unknown) => RequestItem
}

export interface PendingRequest {
  readonly id: string
  readonly outcome: Promise<RequestOutcome>
}

interface Entry {
  readonly open: RequestOpen
  state: RequestState
  item: RequestItem
  settle: (outcome: RequestOutcome) => void
  detach: () => void
}

export class RequestBroker {
  readonly #now: () => string
  readonly #entries = new Map<string, Entry>()

  constructor(now: () => string = () => new Date().toISOString()) {
    this.#now = now
  }

  open(open: RequestOpen): PendingRequest {
    const id = open.item.requestId
    if (this.#entries.has(id)) throw new Error(`Request ${id} is already registered`)
    let settle: (outcome: RequestOutcome) => void = () => undefined
    const outcome = new Promise<RequestOutcome>((resolve) => {
      settle = resolve
    })
    const entry: Entry = {
      open,
      state: "pending",
      item: { ...open.item, status: "waiting" },
      settle,
      detach: () => undefined,
    }
    this.#entries.set(id, entry)
    open.emit({ type: "item.upserted", item: entry.item })
    const { signal } = open
    if (signal?.aborted) {
      this.#finish(id, entry, "cancelled", { kind: "cancelled" })
    } else if (signal) {
      const onAbort = () => this.#finish(id, entry, "cancelled", { kind: "cancelled" })
      signal.addEventListener("abort", onAbort, { once: true })
      entry.detach = () => signal.removeEventListener("abort", onAbort)
    }
    return { id, outcome }
  }

  state(requestId: string): RequestState | undefined {
    return this.#entries.get(requestId)?.state
  }

  respond(requestId: string, response: unknown, scope?: { readonly threadId?: string }): void {
    const entry = this.#entries.get(requestId)
    const foreign = scope?.threadId !== undefined && entry?.open.threadId !== scope.threadId
    if (
      entry === undefined ||
      foreign ||
      entry.state === "expired" ||
      entry.state === "cancelled"
    ) {
      throw new RequestError("request_not_live", requestId)
    }
    if (entry.state === "resolved") throw new RequestError("already_resolved", requestId)
    if (entry.open.validate && !entry.open.validate(response)) {
      throw new RequestError("invalid_response", requestId)
    }
    if (entry.open.complete) entry.item = entry.open.complete(entry.item, response)
    this.#finish(requestId, entry, "resolved", { kind: "resolved", response })
  }

  cancel(requestId: string): void {
    const entry = this.#entries.get(requestId)
    if (entry?.state === "pending")
      this.#finish(requestId, entry, "cancelled", { kind: "cancelled" })
  }

  cancelThread(threadId: string): void {
    for (const [id, entry] of this.#entries) {
      if (entry.state === "pending" && entry.open.threadId === threadId) {
        this.#finish(id, entry, "cancelled", { kind: "cancelled" })
      }
    }
  }

  expire(scope: { readonly provider?: ProviderId; readonly threadId?: string }): void {
    for (const [id, entry] of this.#entries) {
      if (entry.state !== "pending") continue
      if (scope.provider !== undefined && entry.open.provider !== scope.provider) continue
      if (scope.threadId !== undefined && entry.open.threadId !== scope.threadId) continue
      this.#finish(id, entry, "expired", { kind: "expired" })
    }
  }

  #finish(id: string, entry: Entry, state: RequestResolution, outcome: RequestOutcome): void {
    if (entry.state !== "pending") return
    entry.state = state
    entry.detach()
    const at = this.#now()
    const status = state === "resolved" ? "completed" : "cancelled"
    entry.item =
      entry.item.type === "approval_request"
        ? { ...entry.item, status, completedAt: at, updatedAt: at, live: false }
        : { ...entry.item, status, completedAt: at, updatedAt: at }
    entry.open.emit({ type: "item.upserted", item: entry.item })
    entry.open.emit({ type: "request.resolved", requestId: id, resolution: state })
    entry.settle(outcome)
  }
}
