import type { MemoryConnection } from "./engram-engine.ts"

export interface Observation {
  readonly id: number
  readonly type: string
  readonly title: string
  readonly content: string
  readonly project?: string
  readonly revision_count: number
  readonly created_at: string
  readonly updated_at: string
}

export interface StoredPrompt {
  readonly id: number
  readonly content: string
  readonly created_at: string
}

export interface ObservationDraft {
  readonly type: string
  readonly title: string
  readonly content: string
  readonly topic_key?: string
}

export class EngramRefusal extends Error {
  readonly status: number

  constructor(status: number, path: string) {
    super(`engram answered ${status} to ${path.split("?")[0]}`)
    this.status = status
  }
}

export class EngramClient {
  readonly #connection: MemoryConnection
  readonly #signal: AbortSignal

  constructor(connection: MemoryConnection, signal: AbortSignal) {
    this.#connection = connection
    this.#signal = signal
  }

  async #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.#connection.endpoint}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#connection.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: this.#signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new EngramRefusal(response.status, path)
    }
    return (await response.json()) as T
  }

  async #list<T>(path: string, query: Record<string, string>): Promise<readonly T[]> {
    try {
      return await this.#call<readonly T[]>("GET", `${path}?${new URLSearchParams(query)}`)
    } catch (error) {
      if (error instanceof EngramRefusal && error.status === 404) return []
      throw error
    }
  }

  async openSession(id: string, project: string): Promise<string> {
    const session = await this.#call<{ readonly id: string }>("POST", "/sessions", {
      id,
      project,
      directory: "",
      ownership_mode: "project_owned",
      isolated: true,
      resume: true,
    })
    return session.id
  }

  endSession(id: string): Promise<unknown> {
    return this.#call("POST", `/sessions/${encodeURIComponent(id)}/end`, {})
  }

  addPrompt(sessionId: string, project: string, content: string): Promise<unknown> {
    return this.#call("POST", "/prompts", { session_id: sessionId, project, content })
  }

  addObservation(
    sessionId: string,
    project: string,
    draft: ObservationDraft,
  ): Promise<{ readonly id: number }> {
    return this.#call("POST", "/observations", {
      ...draft,
      session_id: sessionId,
      project,
      capture_prompt: false,
    })
  }

  updateObservation(
    id: number,
    project: string,
    changes: Partial<ObservationDraft>,
  ): Promise<Observation> {
    const query = new URLSearchParams({ expected_project: project })
    return this.#call("PATCH", `/observations/${id}?${query}`, changes)
  }

  async observation(id: number, project: string): Promise<Observation | undefined> {
    try {
      const found = await this.#call<Observation>("GET", `/observations/${id}`)
      return found.project === project ? found : undefined
    } catch (error) {
      if (error instanceof EngramRefusal && error.status === 404) return undefined
      throw error
    }
  }

  search(project: string, words: string, limit: number): Promise<readonly Observation[]> {
    return this.#list("/search", { q: words, project, match_mode: "any", limit: String(limit) })
  }

  recentObservations(project: string, limit: number): Promise<readonly Observation[]> {
    return this.#list("/observations/recent", { project, limit: String(limit) })
  }

  recentPrompts(project: string, limit: number): Promise<readonly StoredPrompt[]> {
    return this.#list("/prompts/recent", { project, limit: String(limit) })
  }

  deleteObservation(id: number, project: string): Promise<unknown> {
    const query = new URLSearchParams({ hard: "true", expected_project: project })
    return this.#call("DELETE", `/observations/${id}?${query}`)
  }

  deletePrompt(id: number): Promise<unknown> {
    return this.#call("DELETE", `/prompts/${id}`)
  }
}
