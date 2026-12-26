import { rmSync } from "node:fs"
import { join } from "node:path"
import {
  EMPTY_THREAD_ID,
  isSessionThreadId,
  MAIN_THREAD_ID,
  type SessionThreadSummary,
} from "@aivora/contracts"
import { storedThreads, THREADS_DIR } from "../database.ts"
import type { Result, SessionOrchestrator } from "./orchestrator.ts"

export const IDLE_RELEASE_MS = 15 * 60 * 1000

export interface SessionThreadsOptions {
  readonly create: (
    threadId: string,
    dir: string | undefined,
    onChange: () => void,
  ) => SessionOrchestrator
  readonly dir?: string
  readonly now?: () => number
}

export class SessionThreads {
  readonly #options: SessionThreadsOptions
  readonly #threads = new Map<string, SessionOrchestrator>()
  readonly #listeners = new Set<(threads: readonly SessionThreadSummary[]) => void>()

  constructor(options: SessionThreadsOptions) {
    this.#options = options
    this.ensure(MAIN_THREAD_ID)
    for (const id of this.#stored()) {
      try {
        this.ensure(id)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        process.stderr.write(`aivora-backend: thread ${id} could not be loaded (${reason})\n`)
      }
    }
  }

  ids(): readonly string[] {
    return [...this.#threads.keys()]
  }

  get(id: string): SessionOrchestrator | undefined {
    return this.#threads.get(id)
  }

  ensure(id: string): SessionOrchestrator {
    const known = this.#threads.get(id)
    if (known !== undefined) return known
    const { create, dir } = this.#options
    const thread = create(id, id === EMPTY_THREAD_ID ? undefined : dir, () => this.#changed())
    this.#threads.set(id, thread)
    return thread
  }

  async remove(id: string): Promise<Result> {
    const thread = this.#threads.get(id)
    if (thread === undefined || id === EMPTY_THREAD_ID || thread.discarded) {
      return { ok: false, code: "no_session_running", message: `thread ${id} does not exist` }
    }
    const result = await thread.discard()
    if (!thread.discarded) return result
    this.#threads.delete(id)
    if (result.ok) this.#removeFolder(id)
    if (!result.ok || id === MAIN_THREAD_ID) this.ensure(id)
    this.#changed()
    return result
  }

  list(): readonly SessionThreadSummary[] {
    return [...this.#threads.values()]
      .flatMap((thread) => thread.summary() ?? [])
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
  }

  follow(listener: (threads: readonly SessionThreadSummary[]) => void): () => void {
    listener(this.list())
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  releaseIdle(except: string): void {
    const before = (this.#options.now ?? Date.now)() - IDLE_RELEASE_MS
    for (const [id, thread] of this.#threads) if (id !== except) thread.release(before)
  }

  async close(): Promise<void> {
    await Promise.all([...this.#threads.values()].map((thread) => thread.close()))
  }

  #removeFolder(id: string): void {
    const { dir } = this.#options
    if (dir === undefined || id === MAIN_THREAD_ID || !isSessionThreadId(id)) return
    try {
      rmSync(join(dir, THREADS_DIR, id), {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 25,
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      process.stderr.write(`aivora-backend: thread ${id} left an empty folder (${reason})\n`)
    }
  }

  #changed(): void {
    if (this.#listeners.size === 0) return
    const threads = this.list()
    for (const listener of this.#listeners) listener(threads)
  }

  #stored(): readonly string[] {
    if (this.#options.dir === undefined) return []
    try {
      return storedThreads(this.#options.dir).filter(isSessionThreadId)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      process.stderr.write(`aivora-backend: the saved threads could not be listed (${reason})\n`)
      return []
    }
  }
}
