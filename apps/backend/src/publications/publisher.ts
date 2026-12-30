import { randomUUID } from "node:crypto"
import {
  type Piece,
  PUBLICATION_LIMITS,
  type Publication,
  type PublicationCommand,
  type PublicationRequest,
  publicationAccount,
  publicationMode,
  publicationProblem,
} from "@aivora/contracts"
import type { AgentTools } from "../agent-tools/agent-tools.ts"
import type { AuditLog } from "../audit-log.ts"
import type { BrowserChannel } from "../browser-channel.ts"
import { BrowserLease } from "../browsing/browser-lease.ts"
import type { ClientsStore } from "../clients/clients-store.ts"
import type { LotesStore } from "../lotes/lotes-store.ts"
import { PublicationsError, PublicationsStore } from "./publications-store.ts"
import {
  DOUBT_REASON,
  type JobEnding,
  type JobTiming,
  PublishJob,
  stepText,
} from "./publish-job.ts"

const TIMEOUT_MS = 20 * 60 * 1000
const NO_PAGE = "Sin vincular"
const RESTART_REASON =
  "Aivora se cerró en medio de la publicación, así que no se sabe si llegó a Meta. Compruébalo en Meta."

export class PublisherUnavailable extends Error {}

export interface PublishRun {
  readonly id: string
  readonly prompt: string
  readonly tools: AgentTools
  readonly signal: AbortSignal
}

export type RunPublishAgent = (run: PublishRun) => Promise<void>

export interface PublisherOptions {
  readonly dir?: string
  readonly clients: Pick<ClientsStore, "list" | "metaPageOf" | "clientsWithPage" | "linkMetaPage">
  readonly lotes: LotesStore
  readonly audit: AuditLog
  readonly channel: BrowserChannel
  readonly lease?: BrowserLease
  readonly run: RunPublishAgent
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly timing?: Partial<JobTiming>
}

class WorkTimer {
  readonly #end: () => void
  #left: number
  #since: number | undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(ms: number, end: () => void) {
    this.#left = ms
    this.#end = end
  }

  run(): void {
    if (this.#since !== undefined) return
    this.#since = Date.now()
    this.#timer = setTimeout(this.#end, Math.max(this.#left, 0))
  }

  pause(): void {
    if (this.#since === undefined) return
    clearTimeout(this.#timer)
    this.#left -= Date.now() - this.#since
    this.#since = undefined
  }
}

interface Running {
  readonly id: string
  readonly job: PublishJob
  readonly controller: AbortController
  readonly timer: WorkTimer
  done: Promise<void>
}

function promptFor(piece: Piece, mode: Publication["mode"], account: string): string {
  const { network, format, media, schedule } = piece
  return [
    `Network: ${network}`,
    `Account: ${JSON.stringify(account)}`,
    `Format: ${format}`,
    `Files to attach: ${media.length}`,
    mode === "schedule" && schedule !== undefined
      ? `Schedule it in Meta for ${schedule.date} at ${schedule.time}, time zone ${schedule.timeZone}. If Meta shows another time zone, convert the time.`
      : "Publish it now, without a schedule.",
  ].join("\n")
}

export class Publisher {
  readonly #options: PublisherOptions
  readonly #store: PublicationsStore
  readonly #now: () => number
  readonly #lease: BrowserLease
  #running: Running | undefined
  #closed = false

  constructor(options: PublisherOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
    this.#lease = options.lease ?? new BrowserLease()
    this.#store = new PublicationsStore(options.dir === undefined ? {} : { dir: options.dir })
    this.#recover()
  }

  list(): readonly Publication[] {
    return this.#store.list()
  }

  start({ pieceId, revision, mode, relink }: Extract<PublicationCommand, { kind: "start" }>): void {
    if (this.#closed || this.#running !== undefined) {
      throw new PublicationsError("already_running", "Ya hay una publicación en marcha.")
    }
    const { lotes, clients, audit, channel } = this.#options
    const piece = lotes.list().pieces.find((candidate) => candidate.id === pieceId)
    if (piece === undefined) {
      throw new PublicationsError("unknown_piece", "Esta pieza no existe.")
    }
    if (piece.revision !== revision) {
      throw new PublicationsError(
        "stale_revision",
        "La pieza cambió después de abrirla. Revísala antes de publicarla.",
      )
    }
    const client = clients.list().find((candidate) => candidate.id === piece.clientId)
    const problem = publicationProblem(piece, client)
    if (problem !== undefined) throw new PublicationsError("not_publishable", problem)
    if (publicationMode(piece, this.#now()) !== mode) {
      throw new PublicationsError(
        "not_publishable",
        "La hora de esta pieza ya pasó. Vuelve a abrirla para publicarla ahora.",
      )
    }
    const { network, clientId } = piece
    if (network !== "facebook" && network !== "instagram") return
    const account = publicationAccount(network, client) ?? NO_PAGE
    const id = randomUUID()
    if (!this.#lease.take(id)) {
      throw new PublicationsError(
        "already_running",
        "El agente del chat está usando el navegador. Detén esa respuesta o espera a que termine.",
      )
    }
    try {
      this.#store.put({
        id,
        pieceId,
        clientId,
        revision,
        network,
        mode,
        account,
        status: "running",
        startedAt: this.#time(),
        steps: [],
      })
    } catch (error) {
      this.#lease.release(id)
      throw error
    }
    const page = relink === true ? undefined : clients.metaPageOf(clientId)
    const suggested = client?.metaPageName ?? client?.facebookAccount
    const timer = new WorkTimer(this.#options.timeoutMs ?? TIMEOUT_MS, () =>
      job.end({ kind: "failed", reason: "La publicación tardó demasiado y se detuvo." }),
    )
    const job = new PublishJob({
      piece,
      ...(page === undefined ? {} : { page }),
      ...(suggested === undefined ? {} : { suggestedPage: suggested }),
      clients,
      ask: (request) => {
        if (request === undefined) timer.run()
        else timer.pause()
        this.#ask(id, request)
      },
      linked: ({ name }) => {
        if (network === "facebook") this.#store.put({ ...this.#record(id), account: name })
      },
      ...(this.#options.timing === undefined ? {} : { timing: this.#options.timing }),
      mode,
      account,
      lotes,
      audit,
      channel,
      step: (text) => this.#step(id, text),
    })
    const running: Running = {
      id,
      job,
      controller: new AbortController(),
      timer,
      done: Promise.resolve(),
    }
    this.#running = running
    running.done = this.#run(running, piece, mode)
  }

  stop(id: string): void {
    if (!this.list().some((publication) => publication.id === id)) {
      throw new PublicationsError("unknown_publication", "Esta publicación no existe.")
    }
    if (this.#running?.id === id) this.#running.job.cancel()
  }

  usePage(id: string, name?: string): void {
    this.#record(id)
    if (this.#running?.id === id) void this.#running.job.usePage(name)
  }

  async close(): Promise<void> {
    this.#closed = true
    const running = this.#running
    running?.job.cancel()
    await running?.done
  }

  #time(): string {
    return new Date(this.#now()).toISOString()
  }

  #record(id: string): Publication {
    const publication = this.list().find((candidate) => candidate.id === id)
    if (publication === undefined) {
      throw new PublicationsError("unknown_publication", "Esta publicación no existe.")
    }
    return publication
  }

  #step(id: string, text: string): void {
    const publication = this.#record(id)
    const steps = [...publication.steps, { at: this.#time(), text: stepText(text) }]
    this.#store.put({ ...publication, steps: steps.slice(-PUBLICATION_LIMITS.steps) })
  }

  #ask(id: string, request: PublicationRequest | undefined): void {
    const { request: _, ...publication } = this.#record(id)
    this.#store.put({ ...publication, ...(request === undefined ? {} : { request }) })
  }

  async #run(running: Running, piece: Piece, mode: Publication["mode"]): Promise<void> {
    const { id, job, controller, timer } = running
    timer.run()
    const work = this.#work(running, piece, mode).catch((error: unknown) =>
      job.end({
        kind: error instanceof PublisherUnavailable ? "stopped" : "failed",
        reason: error instanceof Error ? error.message : "El agente falló.",
      }),
    )
    const ending = await job.finished
    timer.pause()
    controller.abort()
    if (!this.#closed) this.#finish(id, job, piece, ending)
    await work
    this.#running = undefined
    this.#lease.release(id)
  }

  async #work({ id, job, controller }: Running, piece: Piece, mode: Publication["mode"]) {
    await job.open()
    const { signal } = controller
    if (!signal.aborted) {
      await this.#options.run({
        id,
        prompt: promptFor(piece, mode, job.account),
        tools: job,
        signal,
      })
    }
    job.end({ kind: "failed", reason: "El agente terminó sin comprobar el resultado en Meta." })
  }

  #finish(id: string, job: PublishJob, piece: Piece, ending: JobEnding): void {
    const target = { pieceId: piece.id, revision: job.revision }
    const { lotes } = this.#options
    const outcome = job.mode === "schedule" ? "scheduled_in_meta" : "published"
    const reason =
      ending.kind === "done" ? "" : job.sent ? `${ending.reason} ${DOUBT_REASON}` : ending.reason
    let result: Pick<Publication, "status" | "reason" | "evidence">
    try {
      if (ending.kind === "done") {
        lotes.apply("publisher", {
          kind: "publish",
          ...target,
          outcome,
          evidence: ending.evidence,
        })
        result = { status: outcome, evidence: ending.evidence }
      } else {
        result = { status: job.sent ? "doubtful" : ending.kind, reason }
        if (job.sent) lotes.apply("publisher", { kind: "doubt", ...target, failure: reason })
        else if (ending.kind === "failed") {
          lotes.apply("publisher", { kind: "fail", ...target, failure: reason })
        }
      }
    } catch {
      result = job.sent
        ? { status: "doubtful", reason: reason === "" ? DOUBT_REASON : reason }
        : { status: "stopped", reason }
    }
    const relink = ending.kind !== "done" && ending.relink === true && !job.sent
    try {
      const { request: _, ...publication } = this.#record(id)
      this.#store.put({
        ...publication,
        ...result,
        ...(relink ? { relink } : {}),
        endedAt: this.#time(),
      })
    } catch {
      process.stderr.write("aivora-backend: the end of a publication could not be saved\n")
    }
  }

  #recover(): void {
    const { lotes } = this.#options
    for (const { request: _, ...publication } of this.list()) {
      if (publication.status !== "running") continue
      const piece = lotes.list().pieces.find(({ id }) => id === publication.pieceId)
      const endedAt = this.#time()
      try {
        if (
          piece?.evidence !== undefined &&
          (piece.status === "published" || piece.status === "scheduled_in_meta")
        ) {
          const { status, evidence } = piece
          this.#store.put({ ...publication, status, evidence, endedAt })
          continue
        }
        if (
          piece?.status === "doubtful" ||
          (piece?.status === "scheduled" && piece.revision === publication.revision)
        ) {
          lotes.apply("publisher", {
            kind: "doubt",
            pieceId: piece.id,
            revision: piece.revision,
            failure: RESTART_REASON,
          })
        }
        this.#store.put({ ...publication, status: "doubtful", reason: RESTART_REASON, endedAt })
      } catch {
        process.stderr.write("aivora-backend: an interrupted publication could not be saved\n")
      }
    }
  }
}
