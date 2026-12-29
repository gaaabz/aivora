import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import {
  isClientId,
  type MediaTarget,
  parseMediaTarget,
  REMOTE_MEDIA_PATH,
  REMOTE_MEDIA_TICKET_PATH,
  REMOTE_PAGE_PATH,
  REMOTE_PAIR_PATH,
  REMOTE_SESSION_PATH,
  type RemoteCode,
  type RemoteCommand,
  type RemoteDevice,
  type RemoteGrant,
  type RemoteOutcome,
  type RemotePairing,
  type RemoteSession,
  type RemoteStatus,
  type RemoteTailscale,
} from "@aivora/contracts"
import type { ClientsStore } from "../clients/clients-store.ts"
import { readRecord, setRecordAside, writeRecord } from "../database.ts"
import { bearerTokenOf, pathnameOf, readRequestBody } from "../harness-routes.ts"
import { findMedia, sendMedia } from "../library/media-files.ts"
import { isRecord, log } from "../stored-file.ts"
import { InterfaceFiles } from "./interface-files.ts"
import { pairingPage } from "./pairing-page.ts"
import { routeAccess } from "./route-access.ts"
import type { Tailscale } from "./tailscale.ts"

export const REMOTE_RECORD = "remote.json"
export const INSTALLATION_RECORD = "installation.json"
export const CODE_LIFE_MS = 5 * 60_000
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60_000
export const PAIR_ATTEMPTS = 10
export const PAIR_WINDOW_MS = 60_000
export const TICKET_LIFE_MS = 6 * 60 * 60_000
export const SERVE_PORTS: readonly number[] = [8444, 8445, 8446, 8447, 8448, 8449]

const HOST = "127.0.0.1"
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
const CODE_LENGTH = 8
const MAX_PAIR_REQUEST_BYTES = 1024
const MAX_TICKET_REQUEST_BYTES = 1024
const CHECK_LIFE_MS = 10_000
const RETRY_MS = 30_000
const LAST_USE_SAVE_MS = 60_000
const HASH_PATTERN = /^[0-9a-f]{64}$/

const REFUSALS: Readonly<Record<Exclude<RemoteTailscale, "ready">, string>> = {
  missing: "Falta Tailscale. Instálalo, inicia sesión y vuelve a intentarlo.",
  signed_out: "Tailscale no tiene la sesión iniciada. Inicia sesión y vuelve a intentarlo.",
  stopped: "Tailscale no está conectado. Conéctalo y vuelve a intentarlo.",
  no_https:
    "Tu red de Tailscale no tiene HTTPS activado. Actívalo en la página de DNS de Tailscale y vuelve a intentarlo.",
  busy: "Otro programa ya usa en Tailscale los puertos que necesita Aivora.",
  failed: "Tailscale no respondió como se esperaba. Vuelve a intentarlo.",
}

const NOT_SAVED = "El cambio no se pudo guardar en el disco."

export type RemoteHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  viaRemote: true,
) => void

interface Pairing extends RemoteGrant {
  readonly id: string
  readonly createdAt: number
  readonly lastUsedAt: number
  readonly keyHash: string
}

interface Published {
  readonly port: number
  readonly proxy: string
}

interface Stored {
  readonly enabled: boolean
  readonly localPort?: number | undefined
  readonly servePort?: number | undefined
  readonly published?: Published | undefined
  readonly pairings: readonly Pairing[]
}

interface PendingCode {
  readonly hash: string
  readonly expiresAt: number
  readonly grant: RemoteGrant
}

interface MediaTicket {
  readonly pairingId: string
  readonly target: MediaTarget
  readonly expiresAt: number
}

export interface RemoteAccessOptions {
  readonly dir?: string
  readonly interfaceDir?: string | undefined
  readonly clients: ClientsStore
  readonly tailscale: Tailscale
  readonly now?: () => number
}

const OFF: Stored = { enabled: false, pairings: [] }

const hashOf = (secret: string): string => createHash("sha256").update(secret).digest("hex")

const sameHash = (one: string, other: string): boolean =>
  timingSafeEqual(Buffer.from(one, "hex"), Buffer.from(other, "hex"))

const isPort = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) > 0 && Number(value) < 65_536

function isPairing(value: unknown): value is Pairing {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    (value.permission === "device" || value.permission === "person") &&
    Array.isArray(value.clients) &&
    value.clients.every(isClientId) &&
    Number.isFinite(value.createdAt) &&
    Number.isFinite(value.lastUsedAt) &&
    typeof value.keyHash === "string" &&
    HASH_PATTERN.test(value.keyHash)
  )
}

function storedFrom(record: Record<string, unknown>): Stored | undefined {
  const { version, enabled, localPort, servePort, published, pairings } = record
  if (version !== 1 || typeof enabled !== "boolean") return undefined
  if (!Array.isArray(pairings) || !pairings.every(isPairing)) return undefined
  const entry =
    isRecord(published) && isPort(published.port) && typeof published.proxy === "string"
      ? { port: published.port, proxy: published.proxy }
      : undefined
  return {
    enabled,
    localPort: isPort(localPort) ? localPort : undefined,
    servePort: isPort(servePort) ? servePort : undefined,
    published: entry,
    pairings,
  }
}

function newCode(): string {
  const letters = Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join("")
  return `${letters.slice(0, CODE_LENGTH / 2)}-${letters.slice(CODE_LENGTH / 2)}`
}

const plainCode = (code: string): string => code.toUpperCase().replace(/[^0-9A-Z]/g, "")

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...(status === 401 ? { "www-authenticate": 'Bearer realm="aivora"' } : {}),
  })
  response.end(JSON.stringify(body))
}

export class RemoteAccess {
  readonly installationId: string
  readonly #dir: string | undefined
  readonly #clients: ClientsStore
  readonly #tailscale: Tailscale
  readonly #now: () => number
  readonly #open = new Map<string, Set<ServerResponse>>()
  readonly #tickets = new Map<string, MediaTicket>()
  readonly #interface: InterfaceFiles
  #handler: RemoteHandler | undefined
  #state: Stored
  #savedAt = 0
  #server: Server | undefined
  #code: PendingCode | undefined
  #attempts: number[] = []
  #tailscaleState: RemoteTailscale = "stopped"
  #address: string | undefined
  #checkedAt = Number.NEGATIVE_INFINITY
  #queue: Promise<unknown> = Promise.resolve()
  #timer: ReturnType<typeof setInterval> | undefined
  #wanted: boolean
  #closed = false

  constructor({ dir, interfaceDir, clients, tailscale, now = Date.now }: RemoteAccessOptions) {
    this.#dir = dir
    this.#interface = new InterfaceFiles(interfaceDir)
    this.#clients = clients
    this.#tailscale = tailscale
    this.#now = now
    this.installationId = this.#loadInstallation()
    this.#state = this.#load()
    this.#wanted = this.#state.enabled
  }

  serve(handler: RemoteHandler): void {
    this.#handler = handler
  }

  start(): void {
    this.#timer = setInterval(() => {
      if (this.#pending()) void this.#exclusive(() => this.#check(true))
    }, RETRY_MS)
    this.#timer.unref()
    if (this.#pending()) void this.#exclusive(() => this.#check(true))
  }

  async status(): Promise<RemoteStatus> {
    await this.#exclusive(() => this.#check(false))
    return this.#snapshot()
  }

  async run(command: RemoteCommand): Promise<RemoteOutcome> {
    switch (command.action) {
      case "enable":
        return this.#exclusive(() => this.#enable())
      case "disable":
        return this.#disable()
      case "create_code":
        return this.#createCode(command)
      case "cancel_code":
        this.#code = undefined
        return this.#done()
      case "revoke":
        return this.#revoke(command.id)
    }
  }

  close(): Promise<void> {
    this.#closed = true
    this.#wanted = false
    clearInterval(this.#timer)
    this.#code = undefined
    const stopped = this.#stopListening()
    return this.#exclusive(async () => {
      await stopped
      await this.#unpublish()
    })
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work)
    this.#queue = next.catch(() => undefined)
    return next
  }

  #loadInstallation(): string {
    const stored = this.#dir === undefined ? undefined : readRecord(this.#dir, INSTALLATION_RECORD)
    if (typeof stored?.id === "string" && stored.id !== "") return stored.id
    const id = randomUUID()
    if (this.#dir !== undefined) {
      writeRecord(this.#dir, INSTALLATION_RECORD, JSON.stringify({ version: 1, id }))
    }
    return id
  }

  #load(): Stored {
    const record = this.#dir === undefined ? undefined : readRecord(this.#dir, REMOTE_RECORD)
    if (this.#dir === undefined || record === undefined) return OFF
    const stored = storedFrom(record)
    if (stored === undefined) setRecordAside(this.#dir, REMOTE_RECORD, "not a valid device list")
    return stored ?? OFF
  }

  #save(change: Partial<Stored>): boolean {
    const next = { ...this.#state, ...change }
    if (
      this.#dir !== undefined &&
      !writeRecord(this.#dir, REMOTE_RECORD, JSON.stringify({ version: 1, ...next }))
    ) {
      return false
    }
    this.#state = next
    this.#savedAt = this.#now()
    return true
  }

  #pending(): boolean {
    const { enabled, published } = this.#state
    return enabled ? this.#address === undefined : published !== undefined
  }

  #live(pairing: Pairing): boolean {
    return this.#now() - pairing.lastUsedAt <= SESSION_IDLE_MS
  }

  #liveCode(): PendingCode | undefined {
    if (this.#code !== undefined && this.#code.expiresAt <= this.#now()) this.#code = undefined
    return this.#code
  }

  #snapshot(): RemoteStatus {
    const { enabled, pairings } = this.#state
    const code = this.#liveCode()
    return {
      installationId: this.installationId,
      enabled,
      tailscale: this.#tailscaleState,
      ...(this.#address === undefined ? {} : { address: this.#address }),
      ...(code === undefined ? {} : { codeExpiresAt: new Date(code.expiresAt).toISOString() }),
      devices: pairings
        .filter((pairing) => this.#live(pairing))
        .map(
          ({ id, name, permission, clients, createdAt, lastUsedAt }): RemoteDevice => ({
            id,
            name,
            permission,
            clients,
            createdAt: new Date(createdAt).toISOString(),
            lastUsedAt: new Date(lastUsedAt).toISOString(),
          }),
        ),
    }
  }

  #done(code?: RemoteCode): RemoteOutcome {
    return { ok: true, status: this.#snapshot(), ...(code === undefined ? {} : { code }) }
  }

  async #check(force: boolean): Promise<void> {
    if (this.#closed || (!force && this.#now() - this.#checkedAt < CHECK_LIFE_MS)) return
    if (this.#state.enabled) {
      this.#tailscaleState = (await this.#listen()) ? await this.#publish(false) : "failed"
    } else {
      this.#tailscaleState = (await this.#tailscale.status()).state
      await this.#unpublish()
    }
    this.#checkedAt = this.#now()
  }

  async #enable(): Promise<RemoteOutcome> {
    if (this.#state.enabled || this.#closed) return this.#done()
    this.#wanted = true
    const result = (await this.#listen()) ? await this.#publish(true) : "failed"
    this.#tailscaleState = result
    this.#checkedAt = this.#now()
    if (this.#wanted && result === "ready" && this.#save({ enabled: true })) return this.#done()
    const cancelled = !this.#wanted
    this.#wanted = false
    await this.#stopListening()
    await this.#unpublish()
    if (cancelled) return this.#done()
    return { ok: false, message: result === "ready" ? NOT_SAVED : REFUSALS[result] }
  }

  async #disable(): Promise<RemoteOutcome> {
    this.#wanted = false
    this.#code = undefined
    const stopped = this.#stopListening()
    const saved = this.#save({ enabled: false })
    this.#state = { ...this.#state, enabled: false }
    await stopped
    await this.#exclusive(() => this.#unpublish())
    return saved ? this.#done() : { ok: false, message: NOT_SAVED }
  }

  #createCode({ name, permission, clients }: RemoteGrant): RemoteOutcome {
    if (!this.#state.enabled || this.#address === undefined) {
      return { ok: false, message: "Activa primero el acceso remoto." }
    }
    const known = new Set(this.#clients.list().map(({ id }) => id))
    if (!clients.every((id) => known.has(id))) {
      return { ok: false, message: "Uno de los clientes ya no existe." }
    }
    const code = newCode()
    const expiresAt = this.#now() + CODE_LIFE_MS
    this.#code = {
      hash: hashOf(plainCode(code)),
      expiresAt,
      grant: { name, permission, clients },
    }
    return this.#done({
      code,
      url: `${this.#address}${REMOTE_PAGE_PATH}#${code}`,
      expiresAt: new Date(expiresAt).toISOString(),
    })
  }

  #revoke(id: string): RemoteOutcome {
    const pairings = this.#state.pairings.filter((pairing) => pairing.id !== id)
    const saved = this.#save({ pairings })
    this.#state = { ...this.#state, pairings }
    for (const response of this.#open.get(id) ?? []) response.destroy()
    return saved
      ? this.#done()
      : {
          ok: false,
          message:
            "El acceso se cortó, pero no se pudo guardar en el disco. Revócalo otra vez si vuelve a aparecer al abrir Aivora.",
        }
  }

  async #listen(): Promise<boolean> {
    if (this.#server !== undefined) return true
    if (!this.#wanted) return false
    const preferred = this.#state.localPort
    const server =
      (preferred === undefined ? undefined : await this.#bind(preferred)) ?? (await this.#bind(0))
    if (server === undefined) return false
    if (!this.#wanted) {
      server.close()
      return false
    }
    this.#server = server
    const { port } = server.address() as AddressInfo
    if (port === preferred || this.#save({ localPort: port })) return true
    await this.#stopListening()
    return false
  }

  #bind(port: number): Promise<Server | undefined> {
    const server = createServer((request, response) => {
      void this.#answer(request, response).catch(() => {
        if (response.headersSent) response.destroy()
        else sendJson(response, 500, { message: "Aivora no pudo responder." })
      })
    })
    return new Promise((resolve) => {
      server.once("error", () => resolve(undefined))
      server.listen(port, HOST, () => {
        server.on("error", () => log("the remote access server reported an error"))
        resolve(server)
      })
    })
  }

  async #stopListening(): Promise<void> {
    const server = this.#server
    this.#server = undefined
    this.#address = undefined
    if (server === undefined) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  async #publish(anyPort: boolean): Promise<RemoteTailscale> {
    const address = this.#server?.address() as AddressInfo | null | undefined
    if (address === undefined || address === null) return "failed"
    const { state, host } = await this.#tailscale.status()
    if (state !== "ready" || host === undefined) {
      if (state !== "failed") this.#address = undefined
      return state === "ready" ? "failed" : state
    }
    const proxy = `http://${HOST}:${address.port}`
    if (this.#state.published !== undefined && this.#state.published.proxy !== proxy) {
      if (!(await this.#unpublish())) return "failed"
    }
    const { servePort } = this.#state
    const ports = [
      ...(servePort === undefined ? [] : [servePort]),
      ...(servePort === undefined || anyPort ? SERVE_PORTS.filter((one) => one !== servePort) : []),
    ]
    for (const port of ports) {
      const use = await this.#tailscale.serving(port)
      if (use === undefined) return "failed"
      const ours = use.kind === "root" && this.#isPublished(port, use.proxy)
      if (!ours && use.kind !== "free") continue
      if (!ours) {
        if (!this.#save({ servePort: port, published: { port, proxy } })) return "failed"
        const added = await this.#tailscale.publish(port, proxy)
        const now = await this.#tailscale.serving(port)
        if (!added || now?.kind !== "root" || now.proxy !== proxy) {
          log("tailscale serve did not publish the remote address")
          return "failed"
        }
      }
      if (this.#server === undefined) return "failed"
      this.#address = `https://${host}:${port}`
      return "ready"
    }
    this.#address = undefined
    return "busy"
  }

  #isPublished(port: number, proxy: string): boolean {
    const { published } = this.#state
    return published?.port === port && published.proxy === proxy
  }

  async #unpublish(): Promise<boolean> {
    const { published } = this.#state
    if (published === undefined) return true
    const use = await this.#tailscale.serving(published.port)
    if (use === undefined) return false
    if (use.kind === "root" && use.proxy === published.proxy) {
      if (!(await this.#tailscale.unpublish(published.port))) return false
    }
    return this.#save({ published: undefined })
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { origin } = request.headers
    if (origin !== undefined && origin !== this.#address) {
      sendJson(response, 403, { message: "Origen no permitido." })
      return
    }
    const path = pathnameOf(request)
    const access = routeAccess(path, request.method)
    if (access === "public") {
      if (path === REMOTE_PAGE_PATH) {
        const { body, headers } = pairingPage(randomBytes(16).toString("base64"))
        response.writeHead(200, headers)
        response.end(body)
      } else if (path === REMOTE_PAIR_PATH) await this.#pair(request, response)
      else await this.#interface.send(path, response)
      return
    }
    if (access === "ticket") {
      await this.#sendMedia(request, response)
      return
    }
    const pairing = this.#pairingOf(request)
    if (pairing === undefined) {
      sendJson(response, 401, { message: "Este dispositivo no está vinculado." })
      return
    }
    if (access === "closed" || (access === "device" && pairing.permission !== "device")) {
      sendJson(response, 403, { message: "Este dispositivo no tiene permiso para esto." })
      return
    }
    this.#track(pairing.id, response)
    if (path === REMOTE_SESSION_PATH) sendJson(response, 200, this.#session(pairing))
    else if (path === REMOTE_MEDIA_TICKET_PATH) await this.#giveTicket(pairing, request, response)
    else if (this.#handler === undefined)
      sendJson(response, 503, { message: "Aivora no está lista." })
    else this.#handler(request, response, true)
  }

  #pairingOf(request: IncomingMessage): Pairing | undefined {
    const key = bearerTokenOf(request)
    if (key === undefined) return undefined
    const hash = hashOf(key)
    const found = this.#state.pairings.find((pairing) => sameHash(pairing.keyHash, hash))
    if (found === undefined || !this.#live(found)) return undefined
    const used = { ...found, lastUsedAt: this.#now() }
    const pairings = this.#state.pairings.map((pairing) => (pairing === found ? used : pairing))
    this.#state = { ...this.#state, pairings }
    if (used.lastUsedAt - this.#savedAt >= LAST_USE_SAVE_MS) this.#save({})
    return used
  }

  async #giveTicket(
    { id: pairingId }: Pairing,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const read = await readRequestBody(request, MAX_TICKET_REQUEST_BYTES)
    if (!read.ok && read.reason === "aborted") return
    let body: unknown
    try {
      body = read.ok ? JSON.parse(read.body) : undefined
    } catch {}
    const target = parseMediaTarget(body)
    if (target === undefined) {
      sendJson(response, 400, { message: "Este archivo no se puede abrir." })
      return
    }
    if ((await findMedia(this.#dir, target)) === undefined) {
      sendJson(response, 404, { message: "No se encontró el archivo en el disco." })
      return
    }
    const now = this.#now()
    for (const [old, { expiresAt }] of this.#tickets) {
      if (expiresAt <= now) this.#tickets.delete(old)
    }
    const ticket = randomBytes(32).toString("base64url")
    this.#tickets.set(ticket, { pairingId, target, expiresAt: now + TICKET_LIFE_MS })
    sendJson(response, 200, { url: `${REMOTE_MEDIA_PATH}?ticket=${ticket}` })
  }

  async #sendMedia(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const id = new URL(request.url ?? "/", `http://${HOST}`).searchParams.get("ticket") ?? ""
    const ticket = this.#tickets.get(id)
    const now = this.#now()
    const pairing = this.#state.pairings.find((one) => one.id === ticket?.pairingId)
    if (
      ticket === undefined ||
      ticket.expiresAt <= now ||
      pairing?.permission !== "device" ||
      !this.#live(pairing)
    ) {
      sendJson(response, 401, { message: "Este enlace ya no sirve. Vuelve a abrir el archivo." })
      return
    }
    this.#tickets.set(id, { ...ticket, expiresAt: now + TICKET_LIFE_MS })
    this.#track(pairing.id, response)
    const file = await findMedia(this.#dir, ticket.target)
    if (file === undefined) {
      sendJson(response, 404, { message: "No se encontró el archivo en el disco." })
    } else await sendMedia(request, response, file)
  }

  #track(id: string, response: ServerResponse): void {
    const open = this.#open.get(id) ?? new Set()
    this.#open.set(id, open)
    open.add(response)
    response.once("close", () => {
      open.delete(response)
      if (open.size === 0 && this.#open.get(id) === open) this.#open.delete(id)
    })
  }

  #session({ id, permission, clients }: Pairing): RemoteSession {
    return {
      installationId: this.installationId,
      pairingId: id,
      permission,
      ...(permission === "device"
        ? {}
        : {
            clients: this.#clients
              .list()
              .filter((client) => clients.includes(client.id))
              .map(({ id, name }) => ({ id, name })),
          }),
    }
  }

  #mayAttempt(): boolean {
    const now = this.#now()
    this.#attempts = this.#attempts.filter((at) => now - at < PAIR_WINDOW_MS)
    if (this.#attempts.length >= PAIR_ATTEMPTS) return false
    this.#attempts.push(now)
    return true
  }

  async #pair(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.#mayAttempt()) {
      sendJson(response, 429, {
        message: "Hubo demasiados intentos. Espera un minuto y vuelve a probar.",
      })
      return
    }
    const read = await readRequestBody(request, MAX_PAIR_REQUEST_BYTES)
    if (!read.ok && read.reason === "aborted") return
    let body: unknown
    try {
      body = read.ok ? JSON.parse(read.body) : undefined
    } catch {}
    const typed = isRecord(body) && typeof body.code === "string" ? plainCode(body.code) : ""
    const pending = this.#liveCode()
    if (pending === undefined || !sameHash(pending.hash, hashOf(typed))) {
      sendJson(response, 400, {
        message:
          "Este código no es correcto, ya se usó o venció. Crea uno nuevo en Aivora, en Ajustes > Dispositivos.",
      })
      return
    }
    this.#code = undefined
    const key = randomBytes(32).toString("base64url")
    const now = this.#now()
    const pairing: Pairing = {
      ...pending.grant,
      id: randomUUID(),
      createdAt: now,
      lastUsedAt: now,
      keyHash: hashOf(key),
    }
    const pairings = [...this.#state.pairings.filter((one) => this.#live(one)), pairing]
    if (!this.#save({ pairings })) {
      sendJson(response, 500, { message: `${NOT_SAVED} Crea otro código y vuelve a probar.` })
      return
    }
    const paired: RemotePairing = {
      key,
      installationId: this.installationId,
      pairingId: pairing.id,
      permission: pairing.permission,
    }
    sendJson(response, 200, paired)
  }
}
