import { randomUUID } from "node:crypto"
import {
  lastSlot,
  parseRoutineCommand,
  parseRoutines,
  ROUTINE_LIMITS,
  type Routine,
  type RoutineCommand,
  type RoutineOutcome,
} from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"
import type { RouteAnswer } from "../harness-routes.ts"
import type { Result } from "../session/orchestrator.ts"

export const ROUTINES_FILE = "routines.json"
export const MAX_ROUTINE_REQUEST_BYTES = 64 * 1024
export const LATE_MS = 2 * 60_000
const TICK_MS = 15_000

export interface RoutineRunner {
  start(routine: Routine, threadId: string): Promise<Result>
  running(threadId: string): boolean
  taken(threadId: string): boolean
}

export interface RoutinesOptions {
  readonly dir?: string
  readonly clients: Pick<ClientsStore, "list">
  readonly runner: RoutineRunner
  readonly now?: () => number
}

export class RoutinesError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class Routines {
  readonly #dir: string | undefined
  readonly #clients: Pick<ClientsStore, "list">
  readonly #runner: RoutineRunner
  readonly #now: () => number
  readonly #starting = new Set<string>()
  #routines: readonly Routine[] | undefined
  #timer: ReturnType<typeof setInterval> | undefined

  constructor({ dir, clients, runner, now = Date.now }: RoutinesOptions) {
    this.#dir = dir
    this.#clients = clients
    this.#runner = runner
    this.#now = now
  }

  list(): readonly Routine[] {
    this.#routines ??= this.#load()
    return this.#routines
  }

  start(): void {
    const tick = (): void => {
      void this.tick().catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error)
        process.stderr.write(`aivora-backend: the routines could not run (${reason})\n`)
      })
    }
    this.#timer ??= setInterval(tick, TICK_MS)
    this.#timer.unref()
    tick()
  }

  close(): void {
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  async apply(command: RoutineCommand): Promise<void> {
    if (command.kind === "create") {
      const { kind: _kind, ...content } = command
      this.#checkClient(content.clientId)
      if (this.list().length >= ROUTINE_LIMITS.count) {
        throw new RoutinesError(409, `Puedes tener ${ROUTINE_LIMITS.count} rutinas como máximo.`)
      }
      const id = randomUUID()
      this.#save([...this.list(), { id, ...content, enabled: false, handledUntil: this.#now() }])
      return
    }
    const routine = this.#find(command.id)
    if (routine === undefined) throw new RoutinesError(404, "Esta rutina no existe.")
    switch (command.kind) {
      case "edit": {
        const { kind: _kind, ...content } = command
        if (content.clientId !== routine.clientId) this.#checkClient(content.clientId)
        this.#put({ ...routine, ...content, handledUntil: this.#now() })
        return
      }
      case "enable":
        this.#put({ ...routine, enabled: command.enabled, handledUntil: this.#now() })
        return
      case "delete":
        this.#save(this.list().filter(({ id }) => id !== command.id))
        return
      case "try":
        if (this.#isRunning(routine)) {
          throw new RoutinesError(409, "Esta rutina ya está trabajando. Espera a que termine.")
        }
        await this.#run(routine, "tried")
    }
  }

  async tick(): Promise<void> {
    const now = this.#now()
    const due: Routine[] = []
    for (const routine of this.list()) {
      if (!routine.enabled) continue
      const slot = lastSlot(routine, now)
      if (slot === undefined || slot <= routine.handledUntil) continue
      const handled = { ...routine, handledUntil: slot }
      if (now - slot > LATE_MS) this.#put({ ...handled, last: { at: slot, result: "missed" } })
      else if (this.#isRunning(routine)) {
        this.#put({ ...handled, last: { at: slot, result: "busy" } })
      } else {
        this.#put(handled)
        due.push(handled)
      }
    }
    await Promise.all(due.map((routine) => this.#run(routine, "started")))
  }

  #isRunning({ id, threadId }: Routine): boolean {
    return this.#starting.has(id) || (threadId !== undefined && this.#runner.running(threadId))
  }

  async #run(routine: Routine, result: "started" | "tried"): Promise<void> {
    const at = this.#now()
    const threadId = this.#newThread(at)
    this.#starting.add(routine.id)
    let last: RoutineOutcome = { at, result }
    try {
      this.#put({ ...routine, threadId, last })
      const answer = await this.#runner.start(routine, threadId)
      if (answer.ok) return
      last = { at, result: "failed", message: answer.message }
    } catch (error) {
      if (error instanceof RoutinesError) throw error
      last = { at, result: "failed", message: "El agente no respondió." }
    } finally {
      this.#starting.delete(routine.id)
    }
    const current = this.#find(routine.id)
    if (current !== undefined) this.#put({ ...current, last })
  }

  #newThread(at: number): string {
    let number = at
    const used = new Set(this.list().map(({ threadId }) => threadId))
    while (used.has(`new-${number}`) || this.#runner.taken(`new-${number}`)) number += 1
    return `new-${number}`
  }

  #find(id: string): Routine | undefined {
    return this.list().find((routine) => routine.id === id)
  }

  #checkClient(clientId: string): void {
    if (!this.#clients.list().some(({ id }) => id === clientId)) {
      throw new RoutinesError(404, "Este cliente no existe.")
    }
  }

  #put(changed: Routine): void {
    this.#save(this.list().map((routine) => (routine.id === changed.id ? changed : routine)))
  }

  #save(next: readonly Routine[]): void {
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, ROUTINES_FILE, JSON.stringify({ version: 1, routines: next }))
    ) {
      throw new RoutinesError(500, "La rutina no se pudo guardar en el disco.")
    }
    this.#routines = next
  }

  #load(): readonly Routine[] {
    if (this.#dir === undefined) return []
    const stored = readRecord(this.#dir, ROUTINES_FILE)
    if (stored === undefined) return []
    const parsed = stored.version === 1 ? parseRoutines(stored.routines) : undefined
    if (parsed !== undefined) return parsed
    setRecordAside(this.#dir, ROUTINES_FILE, "not a valid routine list")
    return []
  }
}

async function answer(routines: Routines, change: () => Promise<void>): Promise<RouteAnswer> {
  try {
    await change()
    return { status: 200, body: JSON.stringify({ routines: routines.list() }) }
  } catch (error) {
    const known = error instanceof RoutinesError
    return {
      status: known ? error.status : 500,
      body: JSON.stringify({ message: known ? error.message : "Las rutinas no se pudieron leer." }),
    }
  }
}

export function answerRoutinesList(routines: Routines): Promise<RouteAnswer> {
  return answer(routines, async () => undefined)
}

export function answerRoutineChange(routines: Routines, rawBody: string): Promise<RouteAnswer> {
  return answer(routines, async () => {
    let body: unknown
    try {
      body = JSON.parse(rawBody)
    } catch {}
    const command = parseRoutineCommand(body)
    if (command === undefined) throw new RoutinesError(400, "La rutina no es válida.")
    await routines.apply(command)
  })
}
