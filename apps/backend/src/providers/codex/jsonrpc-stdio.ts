import type { Readable, Writable } from "node:stream"

export const METHOD_NOT_FOUND = -32601

export class JsonRpcError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = "JsonRpcError"
    this.code = code
    this.data = data
  }
}

export class JsonRpcTimeoutError extends Error {
  readonly method: string

  constructor(method: string, timeoutMs: number) {
    super(`${method} did not answer within ${timeoutMs} ms`)
    this.name = "JsonRpcTimeoutError"
    this.method = method
  }
}

export class JsonRpcClosedError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "JsonRpcClosedError"
  }
}

export type NotificationHandler = (method: string, params: unknown) => void

export type ServerRequestHandler = (method: string, params: unknown) => Promise<unknown>

export interface JsonRpcStdioOptions {
  readonly input: Readable
  readonly output: Writable
  readonly onNotification?: NotificationHandler
  readonly onRequest?: ServerRequestHandler
  readonly onClose?: (reason: string) => void
}

interface Pending {
  readonly method: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout> | undefined
}

type Message = Record<string, unknown>

function isObject(value: unknown): value is Message {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export class JsonRpcStdioClient {
  readonly #output: Writable
  readonly #options: JsonRpcStdioOptions
  readonly #pending = new Map<number, Pending>()
  #nextId = 1
  #buffer = ""
  #closed: string | undefined

  constructor(options: JsonRpcStdioOptions) {
    this.#options = options
    this.#output = options.output
    options.input.setEncoding("utf8")
    options.input.on("data", (chunk: string) => this.#receive(chunk))
    options.input.on("end", () => this.close("server closed its output"))
    options.input.on("error", (error: Error) => this.close(error.message))
    options.output.on("error", (error: Error) => this.close(error.message))
  }

  get closed(): boolean {
    return this.#closed !== undefined
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.#closed !== undefined) return Promise.reject(new JsonRpcClosedError(this.#closed))
    const id = this.#nextId
    this.#nextId += 1
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              this.#pending.delete(id)
              reject(new JsonRpcTimeoutError(method, timeoutMs))
            }, timeoutMs)
      this.#pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      this.#write({ jsonrpc: "2.0", id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.#closed !== undefined) return
    this.#write(
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params },
    )
  }

  close(reason = "client closed"): void {
    if (this.#closed !== undefined) return
    this.#closed = reason
    for (const [id, pending] of this.#pending) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      pending.reject(new JsonRpcClosedError(reason))
      this.#pending.delete(id)
    }
    this.#options.onClose?.(reason)
  }

  #write(message: Message): void {
    this.#output.write(`${JSON.stringify(message)}\n`)
  }

  #receive(chunk: string): void {
    this.#buffer += chunk
    let newline = this.#buffer.indexOf("\n")
    while (newline !== -1) {
      const line = this.#buffer.slice(0, newline).trim()
      this.#buffer = this.#buffer.slice(newline + 1)
      if (line !== "") this.#dispatch(line)
      newline = this.#buffer.indexOf("\n")
    }
  }

  #dispatch(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (!isObject(message)) return
    const { id, method } = message
    if (typeof method === "string") {
      if (typeof id === "number" || typeof id === "string") this.#answer(id, method, message.params)
      else this.#options.onNotification?.(method, message.params)
      return
    }
    if (typeof id !== "number") return
    const pending = this.#pending.get(id)
    if (pending === undefined) return
    this.#pending.delete(id)
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    if (isObject(message.error)) {
      const { code, message: text, data } = message.error
      pending.reject(
        new JsonRpcError(
          typeof code === "number" ? code : -32000,
          typeof text === "string" ? text : `${pending.method} failed`,
          data,
        ),
      )
      return
    }
    pending.resolve(message.result)
  }

  #answer(id: number | string, method: string, params: unknown): void {
    const handler = this.#options.onRequest
    const work =
      handler === undefined
        ? Promise.reject(new JsonRpcError(METHOD_NOT_FOUND, "method not found"))
        : handler(method, params)
    work.then(
      (result) => {
        if (this.#closed === undefined) this.#write({ jsonrpc: "2.0", id, result: result ?? {} })
      },
      (error: unknown) => {
        if (this.#closed !== undefined) return
        const code = error instanceof JsonRpcError ? error.code : -32000
        const text = error instanceof Error ? error.message : String(error)
        this.#write({ jsonrpc: "2.0", id, error: { code, message: text } })
      },
    )
  }
}
